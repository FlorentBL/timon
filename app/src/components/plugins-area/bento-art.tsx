'use client';

/**
 * What the bento's cards draw under their words. All of it is decoration: hidden
 * from assistive technology, and never a picture or a datum of another site.
 */
import { useState, type CSSProperties, type ReactElement } from 'react';
import { ScrollText } from 'lucide-react';
import { t } from '@/lib/i18n';
import type { PluginCategory } from '@/lib/plugin-categories';
import type { PluginView } from '@/lib/plugin-view';
import type { ConnectorEntry } from './connectors/source';
import { ItemTile } from './items/pieces';
import { CATEGORY_ICONS } from './pieces';
import { ViewTile } from './view-row';

const LOGOS = 8;

const FOLDERS = [
  { key: 'inbox', hue: 45, on: true },
  { key: 'studio', hue: 255, on: false },
  { key: 'shop', hue: 155, on: false },
  { key: 'toReview', hue: 60, on: false },
] as const;

/** Invented senders: nobody's mail is shown. */
const MESSAGES = [
  { from: 'Camille Roy', subject: 'quote', tag: 'replyReady', hue: 340 },
  { from: 'Studio Kern', subject: 'mockups', tag: null, hue: 250 },
  { from: null, subject: 'orders', tag: 'sorted', hue: 150 },
  { from: null, subject: 'invoice', tag: null, hue: 80 },
] as const;

export function MailPreview(): ReactElement {
  return (
    <div className="timon-bento-mail" aria-hidden data-bento-art="mail">
      <div className="timon-bento-folders">
        {FOLDERS.map(({ key, hue, on }) => (
          <span key={key} data-on={on ? '' : undefined}>
            <i style={{ '--dot-h': hue } as CSSProperties} />
            {t(`pluginsDiscover.mailPreview.folders.${key}`)}
          </span>
        ))}
      </div>
      <div className="timon-bento-messages">
        {MESSAGES.map(({ from, subject, tag, hue }, index) => {
          const sender = from ?? t(`pluginsDiscover.mailPreview.senders.${subject}`);
          return (
            <div key={subject} data-hot={index === 0 ? '' : undefined}>
              <span className="timon-bento-avatar" style={{ '--av-h': hue } as CSSProperties}>{Array.from(sender)[0]}</span>
              <span className="min-w-0 flex-1">
                <b>{sender}</b>
                <small>{t(`pluginsDiscover.mailPreview.subjects.${subject}`)}</small>
              </span>
              {tag && <em>{t(`pluginsDiscover.mailPreview.tags.${tag}`)}</em>}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** A plugin's picture: one file per mode when Timon ships it, one screenshot from the catalog. */
export function FeatureShot({ light, dark }: { light: string; dark?: string }): ReactElement | null {
  const [broken, setBroken] = useState(false);
  if (broken) return null;
  return (
    <div className="timon-bento-shot" aria-hidden data-bento-art="shot">
      <img src={light} alt="" data-mode={dark ? 'light' : undefined} onError={() => setBroken(true)} />
      {dark && <img src={dark} alt="" data-mode="dark" onError={() => setBroken(true)} />}
    </div>
  );
}

export function LogoMosaic({ connectors }: { connectors: readonly ConnectorEntry[] }): ReactElement | null {
  const marked = connectors.filter((entry) => entry.logo?.mark).slice(0, LOGOS);
  if (marked.length === 0) return null;
  return (
    <div className="timon-bento-mosaic" aria-hidden data-bento-art="logos">
      {marked.map(({ item, logo }) => (
        <ItemTile key={item.id} value={{ kind: 'connector', id: item.id, name: item.name, logo, hue: 0, size: 'sm' }} />
      ))}
    </div>
  );
}

export function ProviderTiles({ views }: { views: readonly PluginView[] }): ReactElement {
  return (
    <div className="timon-bento-providers" aria-hidden data-bento-art="providers">
      {views.map((view) => <ViewTile key={view.id} view={view} />)}
    </div>
  );
}

/** Three examples of what a skill is, one on the other. */
export function SkillSheets(): ReactElement {
  return (
    <div className="timon-bento-sheets" aria-hidden data-bento-art="sheets">
      <span>{t('pluginsDiscover.skillExamples.transcribe')}</span>
      <span>{t('pluginsDiscover.skillExamples.release')}</span>
      <span>
        <ScrollText className="size-4 shrink-0" />
        {t('pluginsDiscover.skillExamples.quote')}
      </span>
    </div>
  );
}

const WAVE = [18, 34, 58, 80, 46, 92, 70, 38, 60, 100, 74, 42, 26, 54, 86, 64, 36, 72, 48, 28, 56, 40, 22, 14];

export function VoiceWave(): ReactElement {
  return (
    <div className="timon-bento-wave" aria-hidden data-bento-art="wave">
      {WAVE.map((height, index) => <i key={index} style={{ height: `${height}%` }} />)}
    </div>
  );
}

export function CategoryMark({ category }: { category: PluginCategory }): ReactElement {
  const Icon = CATEGORY_ICONS[category];
  return (
    <span className="timon-bento-mark" aria-hidden data-bento-art="category">
      <Icon className="size-4" />
    </span>
  );
}
