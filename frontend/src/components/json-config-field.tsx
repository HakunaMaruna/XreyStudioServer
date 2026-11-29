// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
'use client';
import { useId, useMemo, useState, type ReactNode } from 'react';
import { HelpTip } from './ui';
import { useLang } from '../lib/i18n';

type Expect = 'any' | 'object' | 'array';

type Check = { ok: boolean; message?: string; line?: number };

const LINE_HEIGHT = 18;

/** Best-effort line for engines that do not include a position in JSON.parse errors. */
function guessErrorLine(text: string): number | undefined {
  const stack: Array<{ ch: string; line: number }> = [];
  let inString = false;
  let escaped = false;
  let line = 1;
  for (const ch of text) {
    if (ch === '\n') {
      line += 1;
      if (inString) return line;
      continue;
    }
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') { inString = true; continue; }
    if (ch === '{' || ch === '[') { stack.push({ ch, line }); continue; }
    if (ch === '}' || ch === ']') {
      const top = stack.pop();
      if (!top || top.ch !== (ch === '}' ? '{' : '[')) return line;
    }
  }
  if (inString || stack.length) return text.split('\n').length;
  return undefined;
}

function checkJson(text: string, expect: Expect, labels: { invalid: string; object: string; array: string }): Check {
  if (!text.trim()) return { ok: true };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const lineMatch = message.match(/line (\d+)/i);
    const posMatch = message.match(/position (\d+)/i);
    let line = lineMatch ? Number(lineMatch[1]) : undefined;
    if (!line && posMatch) {
      const before = text.slice(0, Number(posMatch[1]));
      line = before.split('\n').length;
    }
    return { ok: false, message, line: line ?? guessErrorLine(text) };
  }
  if (expect === 'object' && (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed))) {
    return { ok: false, message: labels.object, line: 1 };
  }
  if (expect === 'array' && !Array.isArray(parsed)) {
    return { ok: false, message: labels.array, line: 1 };
  }
  return { ok: true };
}

const TOKEN = /("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|([{}[\],:])/g;

function highlight(line: string, lineIndex: number): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let index = 0;
  let match: RegExpExecArray | null;
  TOKEN.lastIndex = 0;
  while ((match = TOKEN.exec(line)) !== null) {
    if (match.index > last) out.push(<span key={`${lineIndex}-p${index++}`}>{line.slice(last, match.index)}</span>);
    if (match[1]) {
      out.push(<span key={`${lineIndex}-s${index++}`} className="jf-string">{match[1]}</span>);
      if (match[2]) out.push(<span key={`${lineIndex}-k${index++}`} className="jf-punct">{match[2]}</span>);
    } else if (match[3]) {
      out.push(<span key={`${lineIndex}-b${index++}`} className="jf-literal">{match[3]}</span>);
    } else if (match[4]) {
      out.push(<span key={`${lineIndex}-n${index++}`} className="jf-number">{match[4]}</span>);
    } else {
      out.push(<span key={`${lineIndex}-c${index++}`} className="jf-punct">{match[5]}</span>);
    }
    last = match.index + match[0].length;
  }
  if (last < line.length) out.push(<span key={`${lineIndex}-p${index}`}>{line.slice(last)}</span>);
  return out;
}

/**
 * Textarea with a syntax-highlight overlay, line numbers, live JSON validation
 * and a formatting button. Keeps the native textarea semantics so existing
 * form submit handlers can keep calling JSON.parse on the same value.
 */
export function JsonConfigField({
  value,
  onChange,
  label,
  hint,
  rows = 6,
  expect = 'any',
}: {
  value: string;
  onChange: (value: string) => void;
  label?: string;
  hint?: string;
  rows?: number;
  expect?: Expect;
}) {
  const { t } = useLang();
  const id = useId();
  const [scroll, setScroll] = useState({ top: 0, left: 0 });
  const lines = useMemo(() => value.split('\n'), [value]);
  const check = useMemo(
    () => checkJson(value, expect, {
      invalid: t.invalidJson,
      object: t.jsonExpectedObject,
      array: t.jsonExpectedArray,
    }),
    [value, expect, t.invalidJson, t.jsonExpectedObject, t.jsonExpectedArray],
  );

  const format = () => {
    try {
      onChange(JSON.stringify(JSON.parse(value), null, 2));
    } catch {
      // Invalid JSON is already reported under the field.
    }
  };

  return (
    <div className="min-w-0 space-y-1">
      {label && (
        <span className="flex min-w-0 items-center gap-1.5">
          <label htmlFor={id} className="min-w-0 text-xs font-medium text-subtle">{label}</label>
          {hint && <HelpTip text={hint} />}
        </span>
      )}
      <div className={`flex overflow-hidden rounded-lg border bg-surface-2 transition-colors focus-within:border-brand ${check.ok ? 'border-line' : 'border-danger/60'}`}>
        <div className="jf-gutter w-9 shrink-0 overflow-hidden border-r border-line bg-surface/60 pt-2 text-right text-[11px] text-subtle" aria-hidden="true">
          <div style={{ transform: `translateY(${-scroll.top}px)` }}>
            {lines.map((_, index) => (
              <div
                key={index}
                className={`pr-1.5 leading-[18px] ${check.line === index + 1 ? 'bg-danger/15 text-danger' : ''}`}
              >
                {index + 1}
              </div>
            ))}
          </div>
        </div>
        <div className="relative min-w-0 flex-1">
          <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
            <div
              className="mono whitespace-pre p-2 text-[12px] leading-[18px]"
              style={{ transform: `translate(${-scroll.left}px, ${-scroll.top}px)` }}
            >
              {lines.map((line, index) => (
                <div
                  key={index}
                  className={`min-h-[18px] leading-[18px] ${check.line === index + 1 ? 'jf-error-line' : ''}`}
                >
                  {line ? highlight(line, index) : '\u00a0'}
                </div>
              ))}
            </div>
          </div>
          <textarea
            id={id}
            value={value}
            onChange={(event) => onChange(event.target.value)}
            onScroll={(event) => setScroll({ top: event.currentTarget.scrollTop, left: event.currentTarget.scrollLeft })}
            rows={rows}
            wrap="off"
            spellCheck={false}
            className="mono relative block w-full resize-y bg-transparent p-2 text-[12px] leading-[18px] text-transparent caret-[var(--fg)] outline-none"
            style={{ height: rows * LINE_HEIGHT + 16 + 2 }}
          />
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
        {check.ok ? (
          <span className="text-success">{t.jsonValid}</span>
        ) : (
          <span className="min-w-0 break-words text-danger" title={check.message}>
            {t.invalidJson}
            {check.line ? ` · ${t.jsonLine.replace('{line}', String(check.line))}` : ''}
          </span>
        )}
        <button type="button" onClick={format} className="rounded border border-line px-1.5 py-0.5 text-subtle transition-colors hover:border-brand hover:text-brand">
          {t.jsonFormat}
        </button>
      </div>
      {hint && <span className="block text-[11px] text-subtle">{hint}</span>}
    </div>
  );
}
