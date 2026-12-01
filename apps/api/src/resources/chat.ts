import { Router } from 'express';
import { z } from 'zod';
import { authenticateRequest, requireRoles, type AuthRepository } from '../auth/auth.js';

const epraPumpPricesUrl = 'https://www.epra.go.ke/pump-prices';
const epraCacheDurationMs = 30 * 60 * 1000;
const epraTownPrompt = 'EPRA pump prices vary by town. Which town should I check? For example, Nairobi or Mombasa.';
const tomtomTrafficReplyPrefix = 'TomTom traffic near your current location, checked at ';
const coordinateSchema = z.object({
  latitude: z.number().finite().min(-90).max(90),
  longitude: z.number().finite().min(-180).max(180),
}).strict();
const requestSchema = z.object({
  messages: z.array(z.object({
    role: z.enum(['user', 'assistant']),
    content: z.string().trim().min(1).max(1_000),
  }).strict()).min(1).max(8),
  location: coordinateSchema.optional(),
}).strict().refine(
  ({ messages }) => messages[messages.length - 1]?.role === 'user',
  'The last chat message must be from the rider.',
).refine(
  ({ messages }) => messages.reduce((total, message) => total + message.content.length, 0) <= 4_000,
  'The chat history is too long.',
);

const groqResponseSchema = z.object({
  choices: z.array(z.object({
    message: z.object({
      content: z.string().trim().min(1).max(4_000),
    }),
  })).min(1),
});

const tomtomFlowResponseSchema = z.object({
  flowSegmentData: z.object({
    currentSpeed: z.number().finite().nonnegative(),
    freeFlowSpeed: z.number().finite().nonnegative(),
    confidence: z.number().finite().min(0).max(1),
    roadClosure: z.boolean(),
  }).passthrough(),
}).passthrough();

export interface EpraPumpPrice {
  validFrom: string;
  validTo: string;
  town: string;
  petrol: string;
  diesel: string;
  kerosene: string;
}

export interface ChatConfiguration {
  groqApiKey?: string;
  groqModel?: string;
  tomtomApiKey?: string;
  fetcher?: typeof fetch;
}

let cachedEpraPrices: { fetchedAt: number; rows: EpraPumpPrice[] } | null = null;

export function parseEpraPumpPriceRows(html: string): EpraPumpPrice[] {
  const rows: EpraPumpPrice[] = [];
  const htmlRows = html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi);

  for (const rowMatch of htmlRows) {
    const rowHtml = rowMatch[1];
    if (!rowHtml) continue;

    const cells = [...rowHtml.matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)]
      .map((cellMatch) => stripHtml(cellMatch[1] ?? ''));
    if (cells.length < 6) continue;

    const [validFromText, validToText, town, petrolText, dieselText, keroseneText] = cells;
    if (!validFromText || !validToText || !town || !petrolText || !dieselText || !keroseneText) continue;
    const validFrom = parseEpraDate(validFromText);
    const validTo = parseEpraDate(validToText);
    const petrol = parseEpraPrice(petrolText);
    const diesel = parseEpraPrice(dieselText);
    const kerosene = parseEpraPrice(keroseneText);
    if (!validFrom || !validTo || !petrol || !diesel || !kerosene) continue;

    rows.push({ validFrom, validTo, town, petrol, diesel, kerosene });
  }

  return rows;
}

export function createChatRouter(
  authRepository: AuthRepository,
  accessTokenSecret: string,
  configuration: ChatConfiguration = {},
): Router {
  const router = Router();
  const fetcher = configuration.fetcher ?? fetch;

  router.post(
    '/',
    authenticateRequest(authRepository, accessTokenSecret),
    requireRoles('RIDER'),
    async (request, response) => {
      const parsed = requestSchema.safeParse(request.body);
      if (!parsed.success) {
        response.status(400).json({
          error: {
            code: 'INVALID_CHAT_MESSAGE',
            message: 'Send up to eight messages with a question no longer than 1,000 characters.',
          },
        });
        return;
      }

      const lastMessage = parsed.data.messages[parsed.data.messages.length - 1];
      if (!lastMessage || lastMessage.role !== 'user') {
        response.status(400).json({
          error: {
            code: 'INVALID_CHAT_MESSAGE',
            message: 'The last chat message must be your question.',
          },
        });
        return;
      }
      const question = lastMessage.content;

      const trafficExplanation = explainTrafficFollowUp(parsed.data.messages, question);
      if (trafficExplanation) {
        response.status(200).json({
          data: {
            reply: trafficExplanation,
            source: 'TomTom Traffic',
          },
        });
        return;
      }

      if (isTrafficQuestion(question)) {
        if (!parsed.data.location) {
          response.status(400).json({
            error: {
              code: 'TRAFFIC_LOCATION_REQUIRED',
              message: 'Allow location access to check traffic near you.',
            },
          });
          return;
        }
        if (!configuration.tomtomApiKey) {
          response.status(503).json({
            error: {
              code: 'TRAFFIC_NOT_CONFIGURED',
              message: 'Live traffic is not configured yet. Ask your SACCO admin to enable TomTom traffic on the Boda-Tracker API.',
            },
          });
          return;
        }

        try {
          const flow = await getTomTomTraffic(fetcher, configuration.tomtomApiKey, parsed.data.location);
          response.status(200).json({
            data: {
              reply: formatTrafficReply(flow),
              source: 'TomTom Traffic',
            },
          });
        } catch (error) {
          console.error(JSON.stringify({
            level: 'error',
            message: 'TomTom live traffic lookup failed',
            errorType: error instanceof Error ? error.name : 'UnknownError',
          }));
          response.status(502).json({
            error: {
              code: 'TRAFFIC_UNAVAILABLE',
              message: 'TomTom live traffic is temporarily unavailable. Please try again later.',
            },
          });
        }
        return;
      }

      const fuelQuestion = getFuelQuestion(parsed.data.messages, question);
      if (fuelQuestion) {
        if (!hasTownContext(fuelQuestion)) {
          response.status(200).json({
            data: {
              reply: epraTownPrompt,
              source: 'EPRA',
            },
          });
          return;
        }

        try {
          const prices = await getEpraPumpPrices(fetcher);
          const town = findTownInQuestion(fuelQuestion, prices);
          if (!town) {
            response.status(200).json({
              data: {
                reply: epraTownPrompt,
                source: 'EPRA',
              },
            });
            return;
          }

          const today = todayInKenya();
          const isCurrent = town.validTo >= today;
          const period = `effective ${formatEpraDate(town.validFrom)} to ${formatEpraDate(town.validTo)}`;
          const statusNote = isCurrent
            ? ''
            : ` This published period has expired, so these are the last listed prices and may not be current.`;
          response.status(200).json({
            data: {
              reply: `${town.town} EPRA pump prices per litre (${period}): petrol KES ${town.petrol}, diesel KES ${town.diesel}, and kerosene KES ${town.kerosene}.${statusNote}`,
              source: 'EPRA',
              dataStatus: isCurrent ? 'current' : 'stale',
            },
          });
          return;
        } catch (error) {
          console.error(JSON.stringify({
            level: 'error',
            message: 'EPRA pump prices could not be retrieved',
            errorType: error instanceof Error ? error.name : 'UnknownError',
          }));
          response.status(502).json({
            error: {
              code: 'FUEL_PRICES_UNAVAILABLE',
              message: 'Official fuel prices are temporarily unavailable. Please try again later.',
            },
          });
          return;
        }
      }

      if (isMapsQuestion(question)) {
        response.status(200).json({
          data: {
            reply: 'I don’t receive your live location in regular chat. Open Maps and tap “Use my current location” to see your position. For nearby traffic, ask “How is traffic near me?”; the app sends your location to the API for a TomTom lookup, not to Groq.',
            action: 'open_maps',
          },
        });
        return;
      }

      if (!configuration.groqApiKey || !configuration.groqModel) {
        response.status(503).json({
          error: {
            code: 'CHAT_NOT_CONFIGURED',
            message: 'The chat assistant is not available yet. Please try again later.',
          },
        });
        return;
      }

      let upstreamResponse: Response;
      try {
        upstreamResponse = await fetcher('https://api.groq.com/openai/v1/chat/completions', {
          method: 'POST',
          headers: {
            authorization: `Bearer ${configuration.groqApiKey}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            model: configuration.groqModel,
            messages: [
              {
                role: 'system',
                content: 'You are Boda-Tracker’s rider support assistant in Kenya. Give concise, practical help with the rider app and boda-boda safety. The app has Today/shift, Trips, Maps, and Account features. Maps uses OpenStreetMap tiles, Photon place search, and OSRM public car-profile route estimates; these are not motorcycle-specific and do not provide live traffic. Nearby traffic is checked separately through TomTom, and fuel prices through EPRA; do not claim either source was checked unless the app provides that result. The app requests foreground location for nearby-traffic questions and sends it to the API for TomTom; location is not included in your messages or stored by Boda-Tracker. For other chat questions, you do not receive the rider’s location. Direct “Where am I?” questions to Maps and do not claim the app never requests location. Do not invent account, trip, fare, expense, vehicle, or identity details. Never request passwords, verification codes, phone numbers, or ask the rider to type exact GPS coordinates.',
              },
              ...parsed.data.messages.slice(-6),
            ],
            temperature: 0.4,
            max_tokens: 450,
          }),
          signal: AbortSignal.timeout(15_000),
        });
      } catch (error) {
        console.error(JSON.stringify({
          level: 'error',
          message: 'Groq chat request failed',
          errorType: error instanceof Error ? error.name : 'UnknownError',
        }));
        response.status(502).json({
          error: {
            code: 'CHAT_PROVIDER_UNAVAILABLE',
            message: 'The chat service could not be reached. Please try again.',
          },
        });
        return;
      }

      if (!upstreamResponse.ok) {
        console.error(JSON.stringify({
          level: 'error',
          message: 'Groq chat request returned an error',
          status: upstreamResponse.status,
        }));
        response.status(upstreamResponse.status === 429 ? 429 : 502).json({
          error: {
            code: upstreamResponse.status === 429 ? 'CHAT_PROVIDER_RATE_LIMITED' : 'CHAT_PROVIDER_UNAVAILABLE',
            message: upstreamResponse.status === 429
              ? 'The chat assistant is busy. Please wait a moment and try again.'
              : 'The chat service could not answer right now. Please try again.',
          },
        });
        return;
      }

      let payload: unknown;
      try {
        payload = await upstreamResponse.json();
      } catch (error) {
        console.error(JSON.stringify({
          level: 'error',
          message: 'Groq chat response was not valid JSON',
          errorType: error instanceof Error ? error.name : 'UnknownError',
        }));
        response.status(502).json({
          error: {
            code: 'CHAT_PROVIDER_INVALID_RESPONSE',
            message: 'The chat service returned an invalid answer. Please try again.',
          },
        });
        return;
      }

      const result = groqResponseSchema.safeParse(payload);
      if (!result.success) {
        console.error(JSON.stringify({
          level: 'error',
          message: 'Groq chat response did not contain a usable answer',
        }));
        response.status(502).json({
          error: {
            code: 'CHAT_PROVIDER_INVALID_RESPONSE',
            message: 'The chat service returned an invalid answer. Please try again.',
          },
        });
        return;
      }

      const answer = result.data.choices[0]?.message.content;
      if (!answer) {
        response.status(502).json({
          error: {
            code: 'CHAT_PROVIDER_INVALID_RESPONSE',
            message: 'The chat service returned an invalid answer. Please try again.',
          },
        });
        return;
      }
      response.status(200).json({ data: { reply: answer } });
    },
  );

  return router;
}

async function getEpraPumpPrices(fetcher: typeof fetch): Promise<EpraPumpPrice[]> {
  if (cachedEpraPrices && Date.now() - cachedEpraPrices.fetchedAt < epraCacheDurationMs) {
    return cachedEpraPrices.rows;
  }

  const upstreamResponse = await fetcher(epraPumpPricesUrl, {
    headers: {
      accept: 'text/html',
      'user-agent': 'Boda-Tracker/1.0',
    },
    signal: AbortSignal.timeout(10_000),
  });
  if (!upstreamResponse.ok) {
    throw new Error(`EPRA returned HTTP ${upstreamResponse.status}.`);
  }

  const html = await upstreamResponse.text();
  const rows = parseEpraPumpPriceRows(html);
  if (rows.length === 0) {
    throw new Error('EPRA pump price data could not be parsed.');
  }
  cachedEpraPrices = { fetchedAt: Date.now(), rows };
  return rows;
}

async function getTomTomTraffic(
  fetcher: typeof fetch,
  apiKey: string,
  location: z.infer<typeof coordinateSchema>,
): Promise<z.infer<typeof tomtomFlowResponseSchema>['flowSegmentData']> {
  const url = new URL('https://api.tomtom.com/traffic/services/4/flowSegmentData/absolute/14/json');
  url.searchParams.set('key', apiKey);
  url.searchParams.set('point', `${location.latitude},${location.longitude}`);
  url.searchParams.set('unit', 'kmph');

  const response = await fetcher(url, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`TomTom returned HTTP ${response.status}.`);

  const result = tomtomFlowResponseSchema.safeParse(await response.json());
  if (!result.success) throw new Error('TomTom returned an invalid traffic response.');
  return result.data.flowSegmentData;
}

function formatTrafficReply(flow: z.infer<typeof tomtomFlowResponseSchema>['flowSegmentData']): string {
  const speed = Math.round(flow.currentSpeed);
  const freeFlowSpeed = Math.round(flow.freeFlowSpeed);
  const condition = flow.roadClosure
    ? 'TomTom reports this road segment is closed.'
    : freeFlowSpeed === 0
      ? 'A free-flow comparison is not available for this road segment.'
      : speed === 0
        ? 'Traffic appears stationary.'
        : speed / freeFlowSpeed < 0.25
          ? 'Traffic is very heavy.'
          : speed / freeFlowSpeed < 0.5
            ? 'Traffic is heavy.'
            : speed / freeFlowSpeed < 0.8
              ? 'Traffic is moving slowly.'
              : 'Traffic is moving close to free-flow speed.';
  const speedComparison = freeFlowSpeed > 0
    ? ` Current speed is ${speed} km/h, compared with ${freeFlowSpeed} km/h in free-flow conditions.`
    : ` Current speed is ${speed} km/h.`;
  const confidenceNote = flow.confidence < 0.5
    ? ` The reading has low confidence (${Math.round(flow.confidence * 100)}%), so treat it as approximate.`
    : '';
  const checkedAt = new Intl.DateTimeFormat('en-KE', {
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'Africa/Nairobi',
  }).format(new Date());

  return `${tomtomTrafficReplyPrefix}${checkedAt} EAT: ${condition}${speedComparison} This describes the closest mapped road segment, not the whole area.${confidenceNote}`;
}

function isTrafficQuestion(question: string): boolean {
  return /\b(?:traffic|congestion|traffic jam|rush hour|road conditions?|road closure)\b/i.test(question);
}

function explainTrafficFollowUp(
  messages: readonly { role: 'user' | 'assistant'; content: string }[],
  question: string,
): string | null {
  if (!isTrafficFollowUpQuestion(question)) return null;

  const replies = messages
    .slice(0, -1)
    .filter((message) => message.role === 'assistant' && message.content.startsWith(tomtomTrafficReplyPrefix));
  if (replies.length === 0) return null;

  const readings = replies
    .map(({ content }) => {
      const match = /Current speed is (\d+(?:\.\d+)?) km\/h(?:, compared with (\d+(?:\.\d+)?) km\/h in free-flow conditions)?/i.exec(content);
      if (!match?.[1]) return null;
      return {
        currentSpeed: match[1],
        freeFlowSpeed: match[2] ?? null,
      };
    })
    .filter((reading): reading is { currentSpeed: string; freeFlowSpeed: string | null } => reading !== null);
  const readingSummary = readings.length > 0
    ? ` Your readings showed ${readings.map(({ currentSpeed, freeFlowSpeed }) => (
      freeFlowSpeed
        ? `${currentSpeed} km/h current speed versus ${freeFlowSpeed} km/h free-flow speed`
        : `${currentSpeed} km/h current speed, with no free-flow comparison available`
    )).join('; ')}.`
    : '';

  return `“Current speed” is TomTom’s estimated speed on the closest mapped road segment at the time checked. “Free-flow speed” is the estimated speed on that segment when traffic is moving normally; a lower current speed can indicate slower traffic.${readingSummary} These are estimates for the mapped segment, not a report for the whole area.`;
}

function isTrafficFollowUpQuestion(question: string): boolean {
  return /\bwhat\s+(?:are|is)\s+(?:these|those|this|that|it|they)\b|\bwhat\s+does\s+(?:this|that|it|the result|the reading)\s+mean\b|\bwhat\s+do\s+(?:these|those|they|the numbers)\s+mean\b|\bexplain\s+(?:this|that|these|those|it|the result|the reading)\b|\b(?:is|are)\s+(?:this|that|these|those|it)\s+(?:good|bad|normal)\b/i.test(question);
}

function isFuelPriceQuestion(question: string): boolean {
  return /\b(?:fuel|petrol|gasoline|diesel|kerosene)\b/i.test(question)
    && /\b(?:price|prices|cost|costs|rate|rates|how much)\b/i.test(question);
}

function getFuelQuestion(
  messages: readonly { role: 'user' | 'assistant'; content: string }[],
  question: string,
): string | null {
  if (isFuelPriceQuestion(question)) return question;

  const previousMessage = messages.at(-2);
  return previousMessage?.role === 'assistant' && previousMessage.content === epraTownPrompt
    ? `fuel price in ${question}`
    : null;
}

function hasTownContext(question: string): boolean {
  for (const match of question.matchAll(/\b(?:in|at|near|around|for)\s+([a-z][a-z'-]*(?:\s+[a-z][a-z'-]*)*)/gi)) {
    const candidate = match[1];
    if (candidate && !/^(?:me|my|here|there|fuel|petrol|gasoline|diesel|kerosene|right|now)\b/i.test(candidate)) {
      return true;
    }
  }
  return false;
}

function isMapsQuestion(question: string): boolean {
  return /\b(?:map|maps|route|routes|directions|navigate|navigation|destination|near me|where am i|current location|my location)\b/i.test(question);
}

function findTownInQuestion(question: string, prices: EpraPumpPrice[]): EpraPumpPrice | null {
  const normalizedQuestion = question.toLocaleLowerCase();
  return [...prices]
    .sort((left, right) => right.town.length - left.town.length)
    .find((price) => normalizedQuestion.includes(price.town.toLocaleLowerCase())) ?? null;
}

function parseEpraDate(value: string): string | null {
  const match = /^(\d{1,2})-(\d{1,2})-(\d{4})$/.exec(value.trim());
  if (!match) return null;
  const day = Number(match[1]);
  const month = Number(match[2]);
  const year = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    return null;
  }
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function parseEpraPrice(value: string): string | null {
  return /^\d+(?:\.\d{1,2})?$/.test(value.trim()) ? value.trim() : null;
}

function stripHtml(value: string): string {
  return value
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&#0?39;|&apos;/gi, '\'')
    .replace(/&quot;/gi, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

function todayInKenya(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Nairobi',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function formatEpraDate(value: string): string {
  return new Intl.DateTimeFormat('en-KE', {
    dateStyle: 'medium',
    timeZone: 'UTC',
  }).format(new Date(`${value}T00:00:00Z`));
}
