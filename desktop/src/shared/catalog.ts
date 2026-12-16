// What the Python brain really supports (src/freefall/providers, live, audio/stt).
// Model names are suggestions; the field takes any id the provider accepts.

export type VendorId =
  | 'openai' | 'anthropic' | 'gemini' | 'openrouter'
  | 'ollama' | 'lmstudio' | 'vllm' | 'openai-compatible' | 'demo'

export interface Vendor {
  id: VendorId
  name: string
  note: string
  local: boolean
  /** Environment variable the brain reads the key from. */
  keyEnv?: string
  keyRequired: boolean
  baseUrl?: string
  models: string[]
  experimental?: boolean
}

export const VENDORS: Vendor[] = [
  { id: 'openai', name: 'OpenAI', note: 'Screens and requests go to OpenAI.', local: false, keyEnv: 'OPENAI_API_KEY', keyRequired: true, models: ['gpt-6-luna'] },
  { id: 'anthropic', name: 'Anthropic', note: 'Screens and requests go to Anthropic.', local: false, keyEnv: 'ANTHROPIC_API_KEY', keyRequired: true, models: ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'] },
  { id: 'gemini', name: 'Google Gemini', note: 'Screens and requests go to Google.', local: false, keyEnv: 'GEMINI_API_KEY', keyRequired: true, models: ['gemini-3.1-flash-lite', 'gemini-3.5-flash-lite'] },
  { id: 'openrouter', name: 'OpenRouter', note: 'Screens and requests go to OpenRouter and the model’s host.', local: false, keyEnv: 'OPENROUTER_API_KEY', keyRequired: true, models: ['google/gemini-3.1-flash-lite', 'anthropic/claude-haiku-5.5'] },
  { id: 'ollama', name: 'Ollama', note: 'Runs on this PC. Needs a model that reads images.', local: true, keyRequired: false, baseUrl: 'http://localhost:11434/v1', models: [] },
  { id: 'lmstudio', name: 'LM Studio', note: 'Runs on this PC. Needs a model that reads images.', local: true, keyRequired: false, baseUrl: 'http://localhost:1234/v1', models: [] },
  { id: 'vllm', name: 'vLLM', note: 'Your own vLLM server.', local: true, keyRequired: false, baseUrl: 'http://localhost:8000/v1', models: [] },
  { id: 'openai-compatible', name: 'OpenAI-compatible', note: 'Any server with the OpenAI chat API. https, or this PC.', local: false, keyEnv: 'OPENAI_COMPATIBLE_API_KEY', keyRequired: false, baseUrl: 'http://localhost:8000/v1', models: [], experimental: true },
  { id: 'demo', name: 'Offline demo', note: 'A scripted plan, no AI and no network. Dry run only.', local: true, keyRequired: false, models: ['demo'] },
]

export const vendor = (id: string): Vendor => VENDORS.find((v) => v.id === id) ?? VENDORS[VENDORS.length - 1]!

export type SttId = 'on-device' | 'openai' | 'gemini' | 'local-server' | 'off'
export const STT: { id: SttId; name: string; note: string; keyOf?: VendorId; models: string[] }[] = [
  { id: 'on-device', name: 'On this PC', note: 'Audio stays on this PC. Download a speech model once.', models: ['parakeet:v3', 'canary:180m-flash', 'whisper:small', 'whisper:turbo'] },
  { id: 'openai', name: 'OpenAI', note: 'Your voice goes to OpenAI.', keyOf: 'openai', models: ['gpt-4o-mini-transcribe', 'gpt-4o-transcribe'] },
  { id: 'gemini', name: 'Google Gemini', note: 'Your voice goes to Google.', keyOf: 'gemini', models: ['gemini-3.1-flash-lite'] },
  { id: 'local-server', name: 'My Whisper server', note: 'Audio stays on this PC. Start a whisper.cpp server on 127.0.0.1 first.', models: ['whisper-1'] },
  { id: 'off', name: 'Off', note: 'Type your requests.', models: [] },
]

export const LIVE: { id: string; name: string; keyOf: VendorId; spec: string }[] = [
  { id: 'gemini', name: 'Gemini Live', keyOf: 'gemini', spec: 'gemini-live:gemini-4-live' },
  { id: 'openai', name: 'OpenAI Realtime', keyOf: 'openai', spec: 'openai-realtime:gpt-realtime-2.1' },
]

export const LANGUAGES: [string, string][] = [
  ['', 'Detect automatically'], ['en', 'English'], ['es', 'Spanish'], ['fr', 'French'], ['de', 'German'], ['pt', 'Portuguese'],
  ['ru', 'Russian'], ['ar', 'Arabic'], ['hi', 'Hindi'], ['te', 'Telugu'], ['zh', 'Chinese'], ['ja', 'Japanese'], ['ko', 'Korean'],
]

export const SPEECH_MODELS: Record<string, string> = {
  'parakeet:v3': 'Parakeet, 670 MB. 25 European languages. Recommended.',
  'canary:180m-flash': 'Canary, 580 MB. English, French, German, Spanish.',
  'whisper:small': 'Whisper small, 250 MB. 99 languages.',
  'whisper:turbo': 'Whisper turbo, 1.1 GB. 99 languages, more accurate.',
}
