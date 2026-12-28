import { stripVTControlCharacters } from 'node:util';
import {
  ConfirmPrompt,
  isCancel,
  MultiSelectPrompt,
  PasswordPrompt,
  SelectPrompt,
  TextPrompt,
} from '@clack/core';
import { cursor, erase } from 'sisteransi';
import { renderAdaptionHeader, theme } from './theme.js';

export { isCancel };

function supportsUnicode(): boolean {
  if (process.platform !== 'win32') return process.env.TERM !== 'linux';
  return Boolean(process.env.CI || process.env.WT_SESSION || process.env.TERM_PROGRAM === "vscode");
}

const UNICODE = supportsUnicode();
const sym = (u: string, ascii: string) => (UNICODE ? u : ascii);

const S_STEP_ACTIVE = sym("◆", "*");
const S_STEP_CANCEL = sym("■", "x");
const S_STEP_ERROR = sym("▲", "!");
const S_STEP_SUBMIT = sym("◇", "o");
const S_BAR = sym("│", "|");
const S_BAR_END = sym("╰", "└");
const S_POINTER = sym("❯", ">");
const S_RADIO_ACTIVE = sym("●", "*");
const S_RADIO_INACTIVE = sym("○", " ");
const S_CHECK_ACTIVE = sym("◻", "[ ]");
const S_CHECK_SELECTED = sym("◼", "[+]");
const S_CHECK_INACTIVE = sym("◻", "[ ]");
const S_PASSWORD_MASK = sym("▪", "•");
const S_INFO = sym("○", "i");
const S_SUCCESS = sym("✓", "+");
const S_WARN = sym("▲", "!");
const S_ERROR = sym("■", "x");

function stepSymbol(state: string): string {
  switch (state) {
    case 'initial':
    case 'active':
      return theme.sky(S_STEP_ACTIVE);
    case 'cancel':
      return theme.error(S_STEP_CANCEL);
    case 'error':
      return theme.warn(S_STEP_ERROR);
    case 'submit':
      return theme.sage(S_STEP_SUBMIT);
    default:
      return theme.muted(S_STEP_SUBMIT);
  }
}

function rail(): string {
  return theme.muted(S_BAR);
}

function activeRail(): string {
  return theme.periwinkle(S_BAR);
}

function activeRailEnd(): string {
  return theme.periwinkle(S_BAR_END);
}

export interface SelectOption<T> {
  value: T;
  label?: string;
  hint?: string;
}

function limitOptions<T>(params: {
  cursor: number;
  options: SelectOption<T>[];
  style: (opt: SelectOption<T>, active: boolean) => string;
  maxItems?: number;
}): string[] {
  const { cursor: idx, options, style } = params;
  const maxItems = params.maxItems ?? 12;
  const rows = Math.max((process.stdout.rows || 24) - 6, 5);
  const windowSize = Math.min(rows, Math.max(maxItems, 5));
  let start = 0;
  if (idx >= start + windowSize - 3) {
    start = Math.max(Math.min(idx - windowSize + 3, options.length - windowSize), 0);
  } else if (idx < start + 2) {
    start = Math.max(idx - 2, 0);
  }
  const hasTop = windowSize < options.length && start > 0;
  const hasBottom = windowSize < options.length && start + windowSize < options.length;
  return options.slice(start, start + windowSize).map((opt, i, arr) => {
    if ((i === 0 && hasTop) || (i === arr.length - 1 && hasBottom)) {
      return theme.muted("...");
    }
    return style(opt, i + start === idx);
  });
}

export function intro(version: string, subtitle = "Connect coding agents to Adaption Inference."): void {
  process.stdout.write(renderAdaptionHeader(version, subtitle));
}

export function outro(message: string): void {
  process.stdout.write(`${rail()}\n${theme.periwinkle(S_BAR_END)}  ${message}\n\n`);
}

export function cancel(message = "Setup cancelled."): void {
  process.stdout.write(`${theme.error(S_BAR_END)}  ${theme.error(message)}\n\n`);
}

export const log = {
  info(message: string): void {
    process.stdout.write(`${rail()}\n${theme.sky(S_INFO)}  ${message}\n`);
  },
  success(message: string): void {
    process.stdout.write(`${rail()}\n${theme.sage(S_SUCCESS)}  ${message}\n`);
  },
  warn(message: string): void {
    process.stdout.write(`${rail()}\n${theme.warn(S_WARN)}  ${theme.warn(message)}\n`);
  },
  error(message: string): void {
    process.stdout.write(`${rail()}\n${theme.error(S_ERROR)}  ${theme.error(message)}\n`);
  },
};

/** Rounded Adaption card with a soft periwinkle border and generous inner spacing. */
export function note(message: string, title = ""): void {
  const rawLines = message.split("\n");
  const maxLine = rawLines.reduce(
    (max, l) => Math.max(max, stripVTControlCharacters(l).length),
    stripVTControlCharacters(title).length + 2,
  );
  const termCols = process.stdout.columns || 100;
  const innerWidth = Math.min(Math.max(maxLine, 44), Math.max(termCols - 10, 44));
  const hBar = sym("─", "-");
  const tl = sym("╭", "+");
  const tr = sym("╮", "+");
  const bl = sym("╰", "+");
  const br = sym("╯", "+");
  const vBar = sym("│", "|");

  const titleLen = stripVTControlCharacters(title).length;
  // Interior width = 2 left spaces + innerWidth content + 2 right spaces = innerWidth + 4
  const totalInterior = innerWidth + 4;
  const topLine = title
    ? `${theme.periwinkle(tl + hBar)} ${theme.blue(title)} ${theme.periwinkle(hBar.repeat(Math.max(totalInterior - titleLen - 3, 2)) + tr)}`
    : theme.periwinkle(tl + hBar.repeat(totalInterior) + tr);

  const bottomLine = theme.periwinkle(bl + hBar.repeat(totalInterior) + br);
  const emptyRow = `${theme.periwinkle(vBar)}${" ".repeat(totalInterior)}${theme.periwinkle(vBar)}`;

  const bodyRows = rawLines.map((line) => {
    const visLen = stripVTControlCharacters(line).length;
    const pad = Math.max(innerWidth - visLen, 0);
    return `${theme.periwinkle(vBar)}  ${line}${" ".repeat(pad)}  ${theme.periwinkle(vBar)}`;
  });

  const out = [
    rail(),
    topLine,
    emptyRow,
    ...bodyRows,
    emptyRow,
    bottomLine,
    "",
  ].join("\n");
  process.stdout.write(out);
}

export function spinner() {
  const frames = UNICODE ? ["◐", "◓", "◑", "◒"] : ["-", "\\", "|", "/"];
  let timer: ReturnType<typeof setInterval> | undefined;
  let idx = 0;
  let text = "";
  const isTTY = Boolean(process.stdout.isTTY);

  return {
    start(msg: string) {
      text = msg;
      process.stdout.write(`${rail()}\n`);
      if (!isTTY) {
        process.stdout.write(`${theme.sky(frames[0])}  ${text}\n`);
        return;
      }
      process.stdout.write(cursor.hide);
      const render = () => {
        const frame = idx % 2 === 0 ? theme.sky(frames[idx % frames.length]) : theme.periwinkle(frames[idx % frames.length]);
        process.stdout.write(`${cursor.to(0)}${erase.line}${frame}  ${text}`);
        idx++;
      };
      render();
      timer = setInterval(render, 90);
    },
    stop(msg?: string) {
      if (timer) {
        clearInterval(timer);
        timer = undefined;
      }
      const finalText = msg ?? text;
      if (isTTY) {
        process.stdout.write(`${cursor.to(0)}${erase.line}${theme.sage(S_STEP_SUBMIT)}  ${finalText}\n${cursor.show}`);
      } else {
        process.stdout.write(`${theme.sage(S_STEP_SUBMIT)}  ${finalText}\n`);
      }
    },
  };
}

export function text(opts: {
  message: string;
  placeholder?: string;
  defaultValue?: string;
  initialValue?: string;
  validate?: (value: string) => string | Error | undefined;
}): Promise<string | symbol> {
  return new TextPrompt({
    validate: opts.validate,
    placeholder: opts.placeholder,
    defaultValue: opts.defaultValue,
    initialValue: opts.initialValue,
    render() {
      const title = `  ${rail()}\n  ${stepSymbol(this.state)}  ${opts.message}\n`;
      const ph = opts.placeholder
        ? theme.inverse(opts.placeholder[0]) + theme.muted(opts.placeholder.slice(1))
        : theme.inverse(" ");
      const val = this.value ? this.valueWithCursor : ph;
      switch (this.state) {
        case 'error':
          return `${title}  ${theme.warn(S_BAR)}  ${val}\n  ${theme.warn(S_BAR_END)}  ${theme.warn(this.error)}\n`;
        case 'submit':
          return `${title}  ${rail()}  ${theme.muted(this.value || opts.placeholder || "")}`;
        case 'cancel':
          return `${title}  ${rail()}  ${theme.strike(theme.muted(this.value ?? ""))}`;
        default:
          return `${title}  ${activeRail()}  ${val}\n  ${activeRailEnd()}\n`;
      }
    },
  }).prompt();
}

export function password(opts: {
  message: string;
  validate?: (value: string) => string | Error | undefined;
}): Promise<string | symbol> {
  return new PasswordPrompt({
    validate: opts.validate,
    mask: S_PASSWORD_MASK,
    render() {
      const title = `  ${rail()}\n  ${stepSymbol(this.state)}  ${opts.message}\n`;
      switch (this.state) {
        case 'error':
          return `${title}  ${theme.warn(S_BAR)}  ${this.masked}\n  ${theme.warn(S_BAR_END)}  ${theme.warn(this.error)}\n`;
        case 'submit':
          return `${title}  ${rail()}  ${theme.muted(this.masked)}`;
        case 'cancel':
          return `${title}  ${rail()}  ${theme.strike(theme.muted(this.masked ?? ""))}`;
        default:
          return `${title}  ${activeRail()}  ${this.valueWithCursor}\n  ${activeRailEnd()}\n`;
      }
    },
  }).prompt();
}

export function confirm(opts: {
  message: string;
  active?: string;
  inactive?: string;
  initialValue?: boolean;
}): Promise<boolean | symbol> {
  const yes = opts.active ?? "Yes";
  const no = opts.inactive ?? "No";
  return new ConfirmPrompt({
    active: yes,
    inactive: no,
    initialValue: opts.initialValue ?? true,
    render() {
      const title = `  ${rail()}\n  ${stepSymbol(this.state)}  ${opts.message}\n`;
      const chosen = this.value ? yes : no;
      switch (this.state) {
        case 'submit':
          return `${title}  ${rail()}  ${theme.muted(chosen)}`;
        case 'cancel':
          return `${title}  ${rail()}  ${theme.strike(theme.muted(chosen))}`;
        default: {
          const yesPart = this.value
            ? `${theme.sky(S_RADIO_ACTIVE)} ${yes}`
            : `${theme.muted(S_RADIO_INACTIVE)} ${theme.muted(yes)}`;
          const noPart = this.value
            ? `${theme.muted(S_RADIO_INACTIVE)} ${theme.muted(no)}`
            : `${theme.sky(S_RADIO_ACTIVE)} ${no}`;
          return `${title}  ${activeRail()}  ${yesPart} ${theme.muted("/")} ${noPart}\n  ${activeRailEnd()}\n`;
        }
      }
    },
  }).prompt() as Promise<boolean | symbol>;
}

export function select<T>(opts: {
  message: string;
  options: SelectOption<T>[];
  initialValue?: T;
  maxItems?: number;
}): Promise<T | symbol> {
  const renderOpt = (o: SelectOption<T>, state: "active" | "inactive" | "selected" | "cancelled") => {
    const label = o.label ?? String(o.value);
    switch (state) {
      case 'active':
        return `${theme.sky(S_POINTER)} ${theme.sky(S_RADIO_ACTIVE)} ${theme.sky(theme.bold(label))}${o.hint ? ` ${theme.periwinkle(`(${o.hint})`)}` : ""}`;
      case 'selected':
        return theme.muted(label);
      case 'cancelled':
        return theme.strike(theme.muted(label));
      default:
        return `  ${theme.muted(S_RADIO_INACTIVE)} ${theme.silver(label)}`;
    }
  };

  return new SelectPrompt({
    options: opts.options,
    initialValue: opts.initialValue,
    render() {
      const title = `  ${rail()}\n  ${stepSymbol(this.state)}  ${opts.message}\n`;
      switch (this.state) {
        case 'submit':
          return `${title}  ${rail()}  ${renderOpt(this.options[this.cursor], "selected")}`;
        case 'cancel':
          return `${title}  ${rail()}  ${renderOpt(this.options[this.cursor], "cancelled")}`;
        default: {
          const items = limitOptions({
            cursor: this.cursor,
            options: this.options,
            maxItems: opts.maxItems,
            style: (o, active) => renderOpt(o, active ? "active" : "inactive"),
          });
          return `${title}  ${activeRail()}  ${items.join(`\n  ${activeRail()}  `)}\n  ${activeRailEnd()}\n`;
        }
      }
    },
  }).prompt() as Promise<T | symbol>;
}

export function multiselect<T>(opts: {
  message: string;
  options: SelectOption<T>[];
  initialValues?: T[];
  required?: boolean;
  maxItems?: number;
}): Promise<T[] | symbol> {
  const renderOpt = (
    o: SelectOption<T>,
    state: "active" | "active-selected" | "selected" | "inactive" | "submitted" | "cancelled",
  ) => {
    const label = o.label ?? String(o.value);
    const activeHint = o.hint ? ` ${theme.periwinkle(`(${o.hint})`)}` : "";
    const mutedHint = o.hint ? ` ${theme.muted(`(${o.hint})`)}` : "";
    switch (state) {
      case 'active':
        return `${theme.sky(S_POINTER)} ${theme.sky(S_CHECK_ACTIVE)} ${theme.sky(theme.bold(label))}${activeHint}`;
      case 'active-selected':
        return `${theme.sky(S_POINTER)} ${theme.sage(S_CHECK_SELECTED)} ${theme.sky(theme.bold(label))}${activeHint}`;
      case 'selected':
        return `  ${theme.sage(S_CHECK_SELECTED)} ${theme.silver(label)}${mutedHint}`;
      case 'submitted':
        return theme.muted(label);
      case 'cancelled':
        return theme.strike(theme.muted(label));
      default:
        return `  ${theme.muted(S_CHECK_INACTIVE)} ${theme.muted(label)}`;
    }
  };

  return new MultiSelectPrompt({
    options: opts.options,
    initialValues: opts.initialValues,
    required: opts.required ?? true,
    validate(value) {
      if (this.required && (!value || value.length === 0)) {
        return "Please select at least one option (space to toggle, enter to confirm).";
      }
      return undefined;
    },
    render() {
      const title = `  ${rail()}\n  ${stepSymbol(this.state)}  ${opts.message}\n`;
      const styleItem = (o: SelectOption<T>, active: boolean) => {
        const sel = this.value.includes(o.value);
        if (active && sel) return renderOpt(o, "active-selected");
        if (sel) return renderOpt(o, "selected");
        return renderOpt(o, active ? "active" : "inactive");
      };
      switch (this.state) {
        case 'submit': {
          const chosen = this.options
            .filter((o) => this.value.includes(o.value))
            .map((o) => renderOpt(o, "submitted"))
            .join(theme.muted(", "));
          return `${title}  ${rail()}  ${chosen || theme.muted("none")}`;
        }
        case 'cancel': {
          const chosen = this.options
            .filter((o) => this.value.includes(o.value))
            .map((o) => renderOpt(o, "cancelled"))
            .join(theme.muted(", "));
          return `${title}  ${rail()}  ${chosen}`;
        }
        case 'error': {
          const items = limitOptions({
            cursor: this.cursor,
            options: this.options,
            maxItems: opts.maxItems,
            style: styleItem,
          });
          return `${title}  ${theme.warn(S_BAR)}  ${items.join(`\n  ${theme.warn(S_BAR)}  `)}\n  ${theme.warn(S_BAR_END)}  ${theme.warn(this.error)}\n`;
        }
        default: {
          const items = limitOptions({
            cursor: this.cursor,
            options: this.options,
            maxItems: opts.maxItems,
            style: styleItem,
          });
          const controls = theme.muted("↑/↓ move · space toggle · enter confirm");
          return `${title}  ${activeRail()}  ${items.join(`\n  ${activeRail()}  `)}\n  ${activeRailEnd()}  ${controls}\n`;
        }
      }
    },
  }).prompt() as Promise<T[] | symbol>;
}
