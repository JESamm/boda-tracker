import { useCallback, useEffect, useRef, useState, type ComponentRef } from 'react';
import * as Location from 'expo-location';
import {
  ActivityIndicator,
  Keyboard,
  KeyboardAvoidingView,
  Linking,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

const epraPumpPricesUrl = 'https://www.epra.go.ke/pump-prices';

type ChatSource = 'EPRA' | 'TomTom Traffic';

type ChatMessage = {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  action?: 'open_maps';
  source?: ChatSource;
};

type ChatApiResponse = {
  data?: {
    reply?: string;
    action?: 'open_maps';
    source?: ChatSource;
  };
  error?: { message?: string };
};

type ChatAssistantProps = {
  accessToken: string;
  apiBaseUrl: string;
  refreshAccessToken: () => Promise<string>;
  visible: boolean;
  onClose: () => void;
  onOpenMaps: () => void;
};

export function ChatAssistant({
  accessToken,
  apiBaseUrl,
  refreshAccessToken,
  visible,
  onClose,
  onOpenMaps,
}: ChatAssistantProps) {
  const [messages, setMessages] = useState<ChatMessage[]>([{
    id: 'welcome',
    role: 'assistant',
    content: 'Hi! Ask me about rider tips, official pump prices, nearby traffic, or how to use Maps.',
  }]);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [isSending, setIsSending] = useState(false);
  const scrollView = useRef<ComponentRef<typeof ScrollView> | null>(null);
  const backdrop = useRef<ComponentRef<typeof View> | null>(null);
  const keyboardTop = useRef<number | null>(null);
  const [keyboardOverlap, setKeyboardOverlap] = useState(0);

  const updateKeyboardOverlap = useCallback(() => {
    const top = keyboardTop.current;
    if (Platform.OS !== 'android' || top === null) return;

    backdrop.current?.measureInWindow((_x, y, _width, height) => {
      if (keyboardTop.current === top) {
        setKeyboardOverlap(Math.max(0, y + height - top));
      }
    });
  }, []);

  useEffect(() => {
    if (Platform.OS !== 'android' || !visible) return;

    const show = Keyboard.addListener('keyboardDidShow', (event) => {
      keyboardTop.current = event.endCoordinates.screenY;
      requestAnimationFrame(updateKeyboardOverlap);
    });
    const hide = Keyboard.addListener('keyboardDidHide', () => {
      keyboardTop.current = null;
      setKeyboardOverlap(0);
    });

    return () => {
      show.remove();
      hide.remove();
    };
  }, [updateKeyboardOverlap, visible]);

  function closeChat() {
    keyboardTop.current = null;
    setKeyboardOverlap(0);
    onClose();
  }

  function openMaps() {
    keyboardTop.current = null;
    setKeyboardOverlap(0);
    onOpenMaps();
  }

  async function sendMessage() {
    const content = message.trim();
    if (!content || isSending) return;

    const userMessage: ChatMessage = {
      id: createMessageId(),
      role: 'user',
      content,
    };
    const nextMessages = [...messages, userMessage];
    setMessages(nextMessages);
    setMessage('');
    setError('');
    setIsSending(true);

    try {
      const location = isTrafficQuestion(content)
        ? await getCurrentLocationForTraffic()
        : undefined;
      const request = (token: string) => fetch(`${apiBaseUrl}/chat`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          messages: nextMessages.slice(-8).map(({ role, content: messageContent }) => ({
            role,
            content: messageContent,
          })),
          ...(location ? { location } : {}),
        }),
      });
      let response = await request(accessToken);
      if (response.status === 401) {
        response = await request(await refreshAccessToken());
      }
      const result = await response.json() as ChatApiResponse;
      const data = result.data;
      const reply = data?.reply;
      if (!response.ok || !reply) {
        throw new Error(result.error?.message ?? 'The assistant could not answer. Please try again.');
      }

      setMessages((current) => [...current, {
        id: createMessageId(),
        role: 'assistant',
        content: reply,
        ...(data.action ? { action: data.action } : {}),
        ...(data.source ? { source: data.source } : {}),
      }]);
    } catch (caught) {
      setError(caught instanceof Error
        ? caught.message
        : 'Could not reach the chat service. Check your connection and try again.');
    } finally {
      setIsSending(false);
    }
  }

  async function openEpraSource() {
    try {
      const supported = await Linking.canOpenURL(epraPumpPricesUrl);
      if (!supported) throw new Error('This device cannot open the EPRA page.');
      await Linking.openURL(epraPumpPricesUrl);
    } catch {
      setError('Could not open the EPRA pump prices page. Visit epra.go.ke/pump-prices in your browser.');
    }
  }

  return (
    <Modal
      animationType="slide"
      onRequestClose={closeChat}
      statusBarTranslucent
      transparent
      visible={visible}
    >
      <View
        onLayout={updateKeyboardOverlap}
        ref={backdrop}
        style={styles.backdrop}
      >
        <Pressable
          accessibilityLabel="Close chat"
          onPress={closeChat}
          style={StyleSheet.absoluteFill}
        />
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          style={styles.keyboardAvoiding}
        >
          <View style={[
            styles.panel,
            keyboardOverlap > 0 && { marginBottom: keyboardOverlap },
          ]}>
            <View style={styles.header}>
              <View style={styles.headerCopy}>
                <Text style={styles.eyebrow}>BODA-TRACKER</Text>
                <Text style={styles.title}>Rider assistant</Text>
              </View>
              <Pressable
                accessibilityLabel="Close rider assistant"
                accessibilityRole="button"
                onPress={closeChat}
                style={styles.closeButton}
              >
                <Text style={styles.closeText}>×</Text>
              </Pressable>
            </View>

            <ScrollView
              contentContainerStyle={styles.messageList}
              keyboardShouldPersistTaps="handled"
              onContentSizeChange={() => scrollView.current?.scrollToEnd({ animated: true })}
              ref={scrollView}
              style={styles.messageScroll}
              showsVerticalScrollIndicator={false}
            >
              {messages.map((item) => (
                <View
                  key={item.id}
                  style={[
                    styles.messageBubble,
                    item.role === 'user' ? styles.userBubble : styles.assistantBubble,
                  ]}
                >
                  <Text style={[
                    styles.messageText,
                    item.role === 'user' && styles.userMessageText,
                  ]}>
                    {item.content}
                  </Text>
                  {item.action === 'open_maps' && (
                    <Pressable
                      accessibilityRole="button"
                      onPress={openMaps}
                      style={styles.actionButton}
                    >
                      <Text style={styles.actionText}>Open Maps</Text>
                    </Pressable>
                  )}
                  {item.source === 'EPRA' && (
                    <Pressable
                      accessibilityRole="link"
                      onPress={() => void openEpraSource()}
                      style={styles.sourceButton}
                    >
                      <Text style={styles.sourceText}>Source: EPRA official pump prices ↗</Text>
                    </Pressable>
                  )}
                  {item.source === 'TomTom Traffic' && (
                    <Text style={styles.sourceText}>Traffic data: TomTom</Text>
                  )}
                </View>
              ))}
              {isSending && (
                <View style={[styles.messageBubble, styles.assistantBubble, styles.loadingBubble]}>
                  <ActivityIndicator color="#0f6cbd" size="small" />
                  <Text style={styles.loadingText}>Checking that for you…</Text>
                </View>
              )}
            </ScrollView>

            <View style={styles.composer}>
              <Text style={styles.disclaimer}>
                General questions go to Groq. Nearby traffic checks send your current location to TomTom, not Groq. Maps route previews are not live traffic. Don’t share passwords, codes, or account details.
              </Text>
              {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
              <View style={styles.inputRow}>
                <TextInput
                  accessibilityLabel="Message the rider assistant"
                  editable={!isSending}
                  maxLength={1_000}
                  multiline
                  onChangeText={setMessage}
                  onSubmitEditing={() => void sendMessage()}
                  placeholder="Ask a question…"
                  placeholderTextColor="#687887"
                  returnKeyType="send"
                  style={styles.input}
                  value={message}
                />
                <Pressable
                  accessibilityLabel="Send message"
                  accessibilityRole="button"
                  disabled={!message.trim() || isSending}
                  onPress={() => void sendMessage()}
                  style={[styles.sendButton, (!message.trim() || isSending) && styles.sendButtonDisabled]}
                >
                  <Text style={styles.sendButtonText}>↑</Text>
                </Pressable>
              </View>
            </View>
          </View>
        </KeyboardAvoidingView>
      </View>
    </Modal>
  );
}

function createMessageId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function isTrafficQuestion(question: string): boolean {
  return /\b(?:traffic|congestion|traffic jam|rush hour|road conditions?|road closure)\b/i.test(question);
}

async function getCurrentLocationForTraffic(): Promise<{ latitude: number; longitude: number }> {
  const permission = await Location.requestForegroundPermissionsAsync();
  if (!permission.granted) {
    throw new Error('Allow location access to check traffic near you. You can enable it in your phone settings.');
  }

  const position = await Location.getCurrentPositionAsync({
    accuracy: Location.Accuracy.Balanced,
  });
  return {
    latitude: position.coords.latitude,
    longitude: position.coords.longitude,
  };
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: 'rgba(5, 16, 27, 0.34)',
  },
  keyboardAvoiding: { flex: 1, width: '100%', justifyContent: 'flex-end' },
  panel: {
    flex: 1,
    maxHeight: '90%',
    overflow: 'hidden',
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    borderTopWidth: 1,
    borderColor: 'rgba(255,255,255,0.42)',
    backgroundColor: 'rgba(220, 235, 248, 0.10)',
  },
  header: {
    minHeight: 78,
    paddingHorizontal: 20,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(255,255,255,0.34)',
    backgroundColor: 'rgba(255,255,255,0.76)',
  },
  headerCopy: { gap: 3 },
  eyebrow: { color: '#0f6cbd', fontSize: 9, fontWeight: '800', letterSpacing: 1.5 },
  title: { color: '#172b3a', fontSize: 20, fontWeight: '800' },
  closeButton: {
    width: 38,
    height: 38,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 20,
    backgroundColor: 'rgba(15,108,189,0.12)',
  },
  closeText: { color: '#17334a', fontSize: 28, lineHeight: 30 },
  messageScroll: { flex: 1 },
  messageList: { flexGrow: 1, paddingHorizontal: 16, paddingTop: 18, paddingBottom: 14, gap: 12 },
  messageBubble: { maxWidth: '88%', padding: 13, borderRadius: 17 },
  userBubble: {
    alignSelf: 'flex-end',
    borderBottomRightRadius: 5,
    backgroundColor: 'rgba(15,108,189,0.94)',
  },
  assistantBubble: {
    alignSelf: 'flex-start',
    borderBottomLeftRadius: 5,
    backgroundColor: 'rgba(255,255,255,0.94)',
  },
  messageText: { color: '#243746', fontSize: 14, lineHeight: 20 },
  userMessageText: { color: '#ffffff' },
  actionButton: {
    minHeight: 34,
    marginTop: 10,
    paddingHorizontal: 12,
    alignSelf: 'flex-start',
    justifyContent: 'center',
    borderRadius: 8,
    backgroundColor: '#0f6cbd',
  },
  actionText: { color: '#ffffff', fontSize: 12, fontWeight: '800' },
  sourceButton: { marginTop: 9 },
  sourceText: { color: '#0f6cbd', fontSize: 11, fontWeight: '700' },
  loadingBubble: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  loadingText: { color: '#425564', fontSize: 12 },
  composer: {
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: Platform.OS === 'ios' ? 22 : 14,
    borderTopWidth: 1,
    borderTopColor: 'rgba(255,255,255,0.35)',
    backgroundColor: 'rgba(245,249,252,0.84)',
  },
  disclaimer: { marginBottom: 8, color: '#596c7a', fontSize: 10, lineHeight: 14 },
  error: { marginBottom: 8, color: '#a4262c', fontSize: 12, lineHeight: 17 },
  inputRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
  input: {
    flex: 1,
    minHeight: 46,
    maxHeight: 104,
    paddingHorizontal: 13,
    paddingTop: 12,
    paddingBottom: 10,
    borderWidth: 1,
    borderColor: 'rgba(39,70,95,0.16)',
    borderRadius: 15,
    backgroundColor: 'rgba(255,255,255,0.96)',
    color: '#172b3a',
    fontSize: 14,
  },
  sendButton: {
    width: 46,
    height: 46,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 15,
    backgroundColor: '#0f6cbd',
  },
  sendButtonDisabled: { opacity: 0.48 },
  sendButtonText: { color: '#ffffff', fontSize: 24, fontWeight: '700', lineHeight: 27 },
});
