// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 苏拾柒 and 沐云Mvyvn

/**
 * The plugin page's own styles.
 *
 * This sheet is deliberately self-contained: it uses DSH's theme tokens with
 * local fallbacks and never relies on dsh-claude-style (or any other plugin)
 * having restyled the controls first. All selectors are scoped below
 * `[data-ddn-ui]`; the settings page and the permission modal share it.
 *
 * Layout values use rem or tokens; 1px is reserved for hairlines. Motion uses
 * transform/opacity only and collapses under `prefers-reduced-motion`.
 */

/** The one style element this plugin owns. */
export const STYLE_ID = 'dsh-desktop-notify-ui'

/** Current sheet contents; exported so tests can assert its invariants. */
export const STYLE_TEXT = `
[data-ddn-ui] {
  --ddn-text: var(--dsw-alias-label-primary, #17181a);
  --ddn-text-2: var(--dsw-alias-label-secondary, #51545a);
  --ddn-text-3: var(--dsw-alias-label-tertiary, #6b6e75);
  --ddn-border: var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.06));
  --ddn-border-strong: var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.12));
  --ddn-field: var(--dsw-alias-bg-layer-1, #ffffff);
  --ddn-overlay: var(--dsw-alias-bg-overlay, #ffffff);
  --ddn-brand: var(--dsw-alias-brand-primary, #17181a);
  --ddn-brand-ink: var(--dsw-alias-bg-base, #ffffff);
  --ddn-hover: var(--dsw-alias-interactive-bg-hover, rgba(20, 22, 26, 0.06));
  --ddn-chip: color-mix(in srgb, var(--ddn-text-3) 18%, transparent);
  --ddn-danger: var(--dsw-alias-state-error-primary, #c62828);
  --ddn-success: var(--dsw-alias-state-success-primary, #16803c);
  --ddn-warning: var(--dsw-alias-state-warn-primary, #b26a00);
  --ddn-radius: 12px;
  --ddn-radius-sm: 8px;
  --ddn-shadow: 0 10px 32px rgba(20, 20, 19, 0.16), 0 2px 8px rgba(20, 20, 19, 0.08);
  --ddn-shadow-dark: 0 8px 28px rgba(0, 0, 0, 0.65), 0 2px 8px rgba(0, 0, 0, 0.45);
  --ddn-ease: cubic-bezier(0.23, 1, 0.32, 1);
  --ddn-spring: cubic-bezier(0.34, 1.56, 0.64, 1);
  --ddn-fast: 120ms;
  --ddn-enter: 220ms;
  color: var(--ddn-text);
  font-family: var(--dsw-font-family, system-ui, -apple-system, "Segoe UI", "Noto Sans SC", sans-serif);
  font-size: 0.8125rem;
  line-height: 1.5;
  text-align: start;
}

body[data-ds-dark-theme] [data-ddn-ui] {
  --ddn-overlay: var(--dsh-claude-card, var(--dsw-alias-bg-layer-2, #353638));
  --ddn-shadow: var(--ddn-shadow-dark);
}

[data-ddn-ui] *,
[data-ddn-ui] *::before,
[data-ddn-ui] *::after {
  box-sizing: border-box;
}

[data-ddn-ui] .ddn-sr-only {
  position: absolute;
  inline-size: 1px;
  block-size: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
  border: 0;
}

[data-ddn-ui].ddn-settings {
  display: flex;
  flex-direction: column;
  gap: 1rem;
  min-inline-size: 0;
  padding-block-start: 1rem;
}

[data-ddn-ui] .ddn-card {
  display: flex;
  flex-direction: column;
  gap: 0;
  min-inline-size: 0;
  padding: 0;
  border: 0;
  background: transparent;
}

[data-ddn-ui] .ddn-card__head {
  display: flex;
  flex-direction: column;
  gap: 0.125rem;
  padding: 1.5rem 0 0.25rem;
}

[data-ddn-ui] .ddn-card:first-child .ddn-card__head {
  padding-block-start: 0;
}

[data-ddn-ui] .ddn-card__title {
  margin: 0;
  color: var(--ddn-text-2);
  font-size: 0.75rem;
  font-weight: 600;
  line-height: 1.125rem;
  letter-spacing: 0.04em;
}

[data-ddn-ui] .ddn-card__hint,
[data-ddn-ui] .ddn-hint {
  margin: 0;
  color: var(--ddn-text-3);
  font-size: 0.75rem;
  line-height: 1.125rem;
}

[data-ddn-ui] .ddn-card > .ddn-status {
  padding-block-end: 0.5rem;
}

[data-ddn-ui] .ddn-summary {
  padding: 0.5rem 0 0.75rem;
}

[data-ddn-ui] .ddn-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.75rem 0.5rem;
  min-block-size: 3.75rem;
  min-inline-size: 0;
  padding: 1rem 0;
  border-block-start: 0.5px solid var(--ddn-border-strong);
}

[data-ddn-ui] .ddn-card__head + .ddn-row {
  border-block-start: none;
}

[data-ddn-ui] .ddn-row__text {
  display: flex;
  flex: 1 1 8.75rem;
  flex-direction: column;
  gap: 0.25rem;
  min-inline-size: 0;
  padding-inline-end: 3rem;
}

[data-ddn-ui] .ddn-row__label {
  color: var(--ddn-text);
  font-size: 0.8125rem;
  font-weight: 500;
  line-height: 1.5;
}

[data-ddn-ui] .ddn-row__hint {
  color: var(--ddn-text-2);
  font-size: 0.75rem;
  line-height: 1.5;
}

[data-ddn-ui] .ddn-row__control {
  display: flex;
  flex: none;
  align-items: center;
  gap: 0.5rem;
}

[data-ddn-ui] .ddn-kind-grid {
  display: flex;
  flex-direction: column;
  min-inline-size: 0;
}

[data-ddn-ui] .ddn-kind {
  display: flex;
  align-items: center;
  flex: 1 1 auto;
  flex-wrap: wrap;
  gap: 0.75rem 0.5rem;
  min-block-size: 3.75rem;
  min-inline-size: 0;
  padding: 1rem 0;
  border-block-start: 0.5px solid var(--ddn-border-strong);
}

[data-ddn-ui] .ddn-kind-grid > .ddn-kind:first-child {
  border-block-start: none;
}

[data-ddn-ui] .ddn-kind__label {
  flex: 1 1 8rem;
  min-inline-size: 0;
  overflow: hidden;
  color: var(--ddn-text);
  font-size: 0.8125rem;
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
}

[data-ddn-ui] .ddn-kind__controls {
  display: flex;
  flex: none;
  align-items: center;
  gap: 1rem;
}

[data-ddn-ui] [data-ddn-disabled="true"] .ddn-row__label,
[data-ddn-ui] [data-ddn-disabled="true"] .ddn-kind__label {
  color: var(--ddn-text-3);
}

[data-ddn-ui] .ddn-switch {
  position: relative;
  flex: 0 0 auto;
  inline-size: 2.25rem;
  block-size: 1.25rem;
  padding: 0.125rem;
  border: none;
  border-radius: 0.625rem;
  background: var(--ddn-chip);
  cursor: pointer;
  transition: background-color 160ms var(--ddn-ease), opacity var(--ddn-fast) var(--ddn-ease);
}

[data-ddn-ui] .ddn-switch::after {
  content: "";
  position: absolute;
  inset: -0.6875rem;
  border-radius: inherit;
}

[data-ddn-ui] .ddn-switch[aria-checked="true"] {
  background: var(--ddn-brand);
}

[data-ddn-ui] .ddn-switch:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

[data-ddn-ui] .ddn-switch:focus-visible {
  outline: 2px solid var(--dsw-focus-ring-color, var(--ddn-brand));
  outline-offset: 2px;
}

[data-ddn-ui] .ddn-switch__knob {
  position: absolute;
  inset-block-start: 0.125rem;
  inset-inline-start: 0.125rem;
  inline-size: 1rem;
  block-size: 1rem;
  border-radius: 999px;
  background: var(--dsw-alias-switch-thumb, #ffffff);
  box-shadow: 0 1px 2px rgba(20, 20, 19, 0.18);
  transform: translateX(0);
  transition: transform 300ms var(--ddn-spring);
}

[data-ddn-ui] .ddn-switch[aria-checked="true"] .ddn-switch__knob {
  background: var(--ddn-brand-ink);
  transform: translateX(1rem);
}

[data-ddn-ui] .ddn-switch:not(:disabled):hover {
  background: color-mix(in srgb, var(--ddn-text-3) 20%, transparent);
}

[data-ddn-ui] .ddn-switch[aria-checked="true"]:not(:disabled):hover {
  background: var(--ddn-brand);
}

[data-ddn-ui] .ddn-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.375rem;
  block-size: 1.875rem;
  padding: 0 0.625rem;
  border: 1px solid var(--ddn-border);
  border-radius: var(--ddn-radius-sm);
  background: var(--ddn-field);
  color: var(--ddn-text);
  font: inherit;
  font-size: 0.75rem;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color var(--ddn-fast) var(--ddn-ease), border-color var(--ddn-fast) var(--ddn-ease),
    transform 100ms var(--ddn-ease);
}

[data-ddn-ui] .ddn-btn:hover:not(:disabled) {
  border-color: var(--ddn-border-strong);
  background: var(--ddn-hover);
}

[data-ddn-ui] .ddn-btn:active:not(:disabled) {
  transform: translateY(1px);
}

[data-ddn-ui] .ddn-btn:focus-visible {
  outline: 2px solid var(--dsw-focus-ring-color, var(--ddn-brand));
  outline-offset: 2px;
}

[data-ddn-ui] .ddn-btn:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

[data-ddn-ui] .ddn-btn--primary {
  border-color: transparent;
  background: var(--ddn-brand);
  color: var(--ddn-brand-ink);
}

[data-ddn-ui] .ddn-btn--primary:hover:not(:disabled) {
  border-color: transparent;
  background: var(--dsw-alias-button-primary-hover, var(--ddn-brand));
}

[data-ddn-ui] .ddn-btn--ghost {
  border-color: transparent;
  background: transparent;
  color: var(--ddn-text-2);
}

[data-ddn-ui] .ddn-btn--ghost:hover:not(:disabled) {
  background: var(--ddn-hover);
  color: var(--ddn-text);
}

[data-ddn-ui] .ddn-btn--sm {
  block-size: 1.75rem;
  padding: 0 0.625rem;
  font-size: 0.75rem;
}

[data-ddn-ui] .ddn-select {
  position: relative;
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  inline-size: 10.5rem;
  min-inline-size: 10.5rem;
  max-inline-size: 10.5rem;
  block-size: 1.75rem;
  padding: 0 0.5rem 0 0.625rem;
  border: 1px solid var(--ddn-border);
  border-radius: var(--ddn-radius-sm);
  background: var(--ddn-field);
  color: var(--ddn-text);
  font: inherit;
  font-size: 0.75rem;
  line-height: 1;
  cursor: pointer;
  transition: background-color var(--ddn-fast) var(--ddn-ease), border-color var(--ddn-fast) var(--ddn-ease);
}

[data-ddn-ui] .ddn-select:hover:not(:disabled) {
  border-color: var(--ddn-border-strong);
  background: var(--ddn-hover);
}

[data-ddn-ui] .ddn-select:focus-visible {
  outline: 2px solid var(--dsw-focus-ring-color, var(--ddn-brand));
  outline-offset: 2px;
}

[data-ddn-ui] .ddn-select:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

[data-ddn-ui] .ddn-select__value {
  flex: 1 1 auto;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

[data-ddn-ui] .ddn-select__chevron {
  flex: 0 0 auto;
  color: var(--ddn-text-3);
  transition: transform 180ms var(--ddn-ease);
}

[data-ddn-ui] .ddn-select[aria-expanded="true"] .ddn-select__chevron {
  transform: rotate(180deg);
}

[data-ddn-ui] .ddn-menu-wrap {
  position: relative;
  display: inline-flex;
}

[data-ddn-ui] .ddn-menu-wrap--open {
  z-index: 30;
}

[data-ddn-ui] .ddn-menu {
  position: absolute;
  z-index: 20;
  inset-block-start: calc(100% + 0.375rem);
  inset-inline-end: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-inline-size: 12rem;
  margin: 0;
  padding: 6px;
  border: 1px solid var(--ddn-border);
  border-radius: var(--ddn-radius);
  background: var(--ddn-overlay);
  box-shadow: var(--ddn-shadow);
  list-style: none;
  animation: ddn-menu-in 150ms var(--ddn-ease) both;
}

[data-ddn-ui] .ddn-menu__item {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: 0.5rem;
  inline-size: 100%;
  min-block-size: 2rem;
  padding: 2px 7px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--ddn-text);
  font: inherit;
  font-size: 0.8125rem;
  line-height: 1.25rem;
  text-align: start;
  cursor: pointer;
  transition: background-color var(--ddn-fast) var(--ddn-ease);
}

[data-ddn-ui] .ddn-menu__item:hover,
[data-ddn-ui] .ddn-menu__item:focus-visible {
  background: var(--ddn-hover);
  outline: none;
}

[data-ddn-ui] .ddn-menu__label {
  flex: 1 1 auto;
  min-inline-size: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

[data-ddn-ui] .ddn-menu__item[aria-selected="true"] .ddn-menu__label {
  font-weight: 500;
}

[data-ddn-ui] .ddn-menu__check {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  inline-size: 1rem;
  block-size: 1rem;
  color: var(--ddn-brand);
}

[data-ddn-ui] .ddn-status {
  display: flex;
  align-items: center;
  gap: 1rem;
  min-inline-size: 0;
}

[data-ddn-ui] .ddn-status__dot {
  flex: 0 0 auto;
  inline-size: 0.5rem;
  block-size: 0.5rem;
  border-radius: 999px;
  background: var(--ddn-text-3);
}

[data-ddn-ui] .ddn-status__dot[data-tone="ok"] {
  background: var(--ddn-success);
}

[data-ddn-ui] .ddn-status__dot[data-tone="warn"] {
  background: var(--ddn-warning);
}

[data-ddn-ui] .ddn-status__dot[data-tone="error"] {
  background: var(--ddn-danger);
}

[data-ddn-ui] .ddn-status__text {
  overflow: hidden;
  color: var(--ddn-text-3);
  font-size: 0.75rem;
  line-height: 1rem;
  text-overflow: ellipsis;
  white-space: nowrap;
}

[data-ddn-ui] .ddn-error {
  margin: 0;
  color: var(--ddn-danger);
  font-size: 0.75rem;
  line-height: 1.5;
}

[data-ddn-ui] .ddn-note {
  margin: 0;
  padding-block-end: 1rem;
  color: var(--ddn-text-3);
  font-size: 0.75rem;
  line-height: 1.5;
}

[data-ddn-ui].ddn-overlay {
  position: fixed;
  z-index: 2147483000;
  inset: 0;
  display: grid;
  place-items: center;
  padding: 1.5rem;
  background: var(--dsw-alias-bg-mask-1, rgba(0, 0, 0, 0.35));
  animation: ddn-overlay-in 160ms var(--ddn-ease) both;
}

[data-ddn-ui] .ddn-modal {
  display: flex;
  flex-direction: column;
  inline-size: min(26rem, 100%);
  max-block-size: calc(100dvh - 3rem);
  overflow: auto;
  padding: 1.25rem 1.375rem 1.125rem;
  border: 1px solid var(--ddn-border);
  border-radius: var(--ddn-radius);
  background: var(--ddn-overlay);
  box-shadow: var(--ddn-shadow);
  animation: ddn-modal-in var(--ddn-enter) var(--ddn-ease) both;
}

[data-ddn-ui] .ddn-modal__title {
  margin: 0 0 0.375rem;
  color: var(--ddn-text);
  font-size: 1rem;
  font-weight: 600;
  line-height: 1.4;
}

[data-ddn-ui] .ddn-modal__body {
  margin: 0 0 1rem;
  color: var(--ddn-text-2);
  font-size: 0.8125rem;
  line-height: 1.6;
}

[data-ddn-ui] .ddn-modal__actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 0.5rem;
}

@keyframes ddn-overlay-in {
  from { opacity: 0; }
  to { opacity: 1; }
}

@keyframes ddn-modal-in {
  from { opacity: 0; transform: translateY(0.5rem) scale(0.97); }
  to { opacity: 1; transform: none; }
}

@keyframes ddn-menu-in {
  from { opacity: 0; transform: translateY(-0.25rem) scale(0.98); }
  to { opacity: 1; transform: none; }
}

@media (prefers-reduced-motion: reduce) {
  [data-ddn-ui] .ddn-overlay,
  [data-ddn-ui] .ddn-modal,
  [data-ddn-ui] .ddn-menu {
    animation: none;
  }

  [data-ddn-ui] .ddn-btn,
  [data-ddn-ui] .ddn-select,
  [data-ddn-ui] .ddn-select__chevron,
  [data-ddn-ui] .ddn-switch,
  [data-ddn-ui] .ddn-switch__knob,
  [data-ddn-ui] .ddn-menu__item {
    transition: none;
  }

  [data-ddn-ui] .ddn-btn:active:not(:disabled) {
    transform: none;
  }
}
`

/** Inject or refresh the sheet. Hot reload replaces the old contents. */
export function ensureStyles(): void {
  if (typeof document === 'undefined') return
  try {
    let element = document.getElementById(STYLE_ID)
    if (element === null) {
      element = document.createElement('style')
      element.id = STYLE_ID
      document.head.append(element)
    }
    if (element.textContent !== STYLE_TEXT) element.textContent = STYLE_TEXT
  } catch {
    // A page that forbids style injection still gets the functional controls.
  }
}
