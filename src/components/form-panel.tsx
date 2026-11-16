'use client';
import { useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { OfflineContext } from './connectivity';

function revealAncestors(element: HTMLElement) {
  if (element.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
  for (let parent: HTMLElement | null = element; parent; parent = parent.parentElement) {
    if (parent instanceof HTMLDetailsElement) parent.open = true;
  }
  return true;
}

export function FormPanel({
  title,
  defaultOpen = false,
  children,
  className = 'form-panel',
  id,
}: {
  title: ReactNode;
  defaultOpen?: boolean;
  children: ReactNode;
  className?: string;
  id?: string;
}) {
  const offline = useContext(OfflineContext);
  const [initialOpen] = useState(defaultOpen);
  const panel = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (defaultOpen && panel.current) panel.current.open = true;
  }, [defaultOpen]);
  useEffect(() => {
    if (offline) return;
    const node = panel.current;
    if (!node) return;
    let previous = new Map<HTMLElement, string>();
    const revealNewErrors = () => {
      const current = new Map<HTMLElement, string>();
      for (const field of node.querySelectorAll<HTMLElement>(
        '[role="alert"], [aria-invalid="true"]',
      )) {
        const message =
          field.getAttribute('aria-invalid') === 'true' ? 'invalid' : field.textContent?.trim();
        if (!message) continue;
        const seen = previous.get(field);
        if (seen === message || revealAncestors(field)) current.set(field, message);
        else if (seen !== undefined) current.set(field, seen);
      }
      previous = current;
    };
    revealNewErrors();
    const observer = new MutationObserver(revealNewErrors);
    observer.observe(node, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['role', 'aria-invalid', 'hidden', 'inert', 'aria-hidden'],
    });
    return () => observer.disconnect();
  }, [offline]);
  return (
    <details
      ref={panel}
      id={id}
      className={className}
      open={initialOpen}
      onInvalidCapture={(event) => revealAncestors(event.target as HTMLElement)}
      onSubmitCapture={(event) => revealAncestors(event.target as HTMLElement)}
    >
      <summary className="min-h-11 cursor-pointer py-3 font-semibold">{title}</summary>
      {children}
    </details>
  );
}
