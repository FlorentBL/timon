'use client';

/**
 * The bento of Discover: the host of `plugins.bento`, and the product's
 * occupant. A card that leads somewhere has one link, stretched over it; its
 * Install button stands above. The colours and the grid are in `globals.css`
 * (`timon-bento`).
 */
import type { CSSProperties, ReactElement } from 'react';
import Link from 'next/link';
import { t } from '@/lib/i18n';
import { PLUGINS_BENTO_SLOT } from '@/lib/plugin-host/slots';
import { PluginBentoProvider, usePluginBento, type PluginBentoCard, type PluginBentoValue } from './bento-context';
import { Piece } from './pieces';

function Card({ card }: { card: PluginBentoCard }): ReactElement {
  const title = card.href && !card.linkLabel
    ? <Link href={card.href} className="timon-bento-link">{card.title}</Link>
    : card.title;
  const footer = card.action || card.linkLabel || card.note || card.status === 'soon';
  return (
    <article
      className="timon-bento-card"
      data-bento={card.id}
      data-kind={card.kind}
      data-tone={card.tone}
      data-status={card.status ?? undefined}
      data-rows={card.rows}
      style={{ '--bt-h': card.hue, '--bt-cols': card.columns, '--bt-medium': card.mediumColumns } as CSSProperties}
    >
      <div className="timon-bento-text">
        <h2>{title}</h2>
        {card.text && <p>{card.text}</p>}
        {footer && (
          <div className="timon-bento-footer">
            {card.action && <span className="timon-bento-action">{card.action}</span>}
            {card.href && card.linkLabel && (
              <Link href={card.href} className="timon-bento-link timon-bento-pill" data-quiet={card.action ? '' : undefined}>
                {card.linkLabel}
              </Link>
            )}
            {card.status === 'soon' && <span className="timon-bento-soon">{t('pluginsDiscover.soon')}</span>}
            {card.note && <span className="timon-bento-note">{card.note}</span>}
          </div>
        )}
      </div>
      {card.art}
    </article>
  );
}

export function ProductPluginBento(): ReactElement | null {
  const bento = usePluginBento();
  if (!bento) return null;
  return (
    <section aria-label={t('pluginsDiscover.featured')} className="timon-bento">
      <div className="timon-bento-grid">
        {bento.cards.map((card) => <Card key={card.id} card={card} />)}
      </div>
    </section>
  );
}

export function PluginBento({ value }: { value: PluginBentoValue }): ReactElement {
  return (
    <PluginBentoProvider value={value}>
      <Piece slot={PLUGINS_BENTO_SLOT} Product={ProductPluginBento} />
    </PluginBentoProvider>
  );
}
