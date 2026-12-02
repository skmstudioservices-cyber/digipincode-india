/** HTML string helpers for pages that build cards via set:html (e.g. [...path].astro). */

export function cardLink(
  href: string,
  title: string,
  detail?: string,
  icon?: string
): string {
  const ico = icon ? `<span class="card-ico" aria-hidden="true">${icon}</span>` : '';
  const d = detail ? `<span class="card-detail">${detail}</span>` : '';
  const safeTitle = String(title);
  return `<a class="card card-link" href="${href}" data-track="card" data-track-label="${safeTitle.replace(/"/g, '')}">${ico}<span class="card-title">${safeTitle}</span>${d}</a>`;
}

export function cardsGrid(items: string[]): string {
  return `<div class="cards">${items.join('')}</div>`;
}
