/**
 * Telegram sends `/start` by itself when someone opens a chat with the bot.
 * It is not a request for the agent, so the poller answers it with a short
 * welcome instead of starting a mission.
 */
import type { TelegramMessage } from './telegram-api';

/** `/start`, `/start <payload>` and `/start@<bot>` (with or without payload). */
const START = /^\/start(?:@[A-Za-z0-9_]+)?(?:\s.*)?$/s;

export function isStartCommand(message: TelegramMessage): boolean {
  if (message.document || message.photo || message.voice) return false;
  return START.test((message.text ?? '').trim());
}

const WELCOME: Record<string, string> = {
  en: 'Hello! Send me a message and I will pass it to your agent.',
  fr: 'Bonjour ! Envoyez-moi un message et je le transmettrai à votre agent.', // i18n-exempt: Telegram welcome in the sender's language, not the app's; french-ok: the French welcome shown to French-speaking Telegram users
  es: '¡Hola! Envíame un mensaje y se lo pasaré a tu agente.', // i18n-exempt: Telegram welcome in the sender's language, not the app's
  de: 'Hallo! Schick mir eine Nachricht, ich leite sie an deinen Agenten weiter.',
  it: 'Ciao! Scrivimi un messaggio e lo passerò al tuo agente.',
  pt: 'Olá! Envie-me uma mensagem e eu a passarei ao seu agente.',
  nl: 'Hallo! Stuur me een bericht en ik geef het door aan je agent.',
};

/** The welcome in the sender's Telegram language, English when unknown. */
export function welcomeText(languageCode?: string): string {
  const base = (languageCode ?? '').toLowerCase().split(/[-_]/)[0] ?? '';
  return WELCOME[base] ?? WELCOME.en!;
}
