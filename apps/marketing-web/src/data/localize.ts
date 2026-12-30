/** Locales the site prerenders. English owns the root; Simplified Chinese lives under `/zh/`. */
export const locales = ["en", "zh"] as const;
export type Locale = (typeof locales)[number];

export const localeTag = { en: "en", zh: "zh-Hans" } as const satisfies Record<Locale, string>;
export const ogLocale = { en: "en_US", zh: "zh_CN" } as const satisfies Record<Locale, string>;

const pairBrand = Symbol("pair");
const verbatimBrand = Symbol("verbatim");

/** One piece of copy in both locales. Authoring them side by side keeps the two sites structurally equal. */
export interface Pair {
  readonly [pairBrand]: true;
  readonly en: string;
  readonly zh: string;
}

/** Intentionally untranslated literal (brand name, domain example, numeral, scope, header, or code token). */
export interface Verbatim {
  readonly [verbatimBrand]: true;
  readonly text: string;
}

export const t = (en: string, zh: string): Pair => ({ [pairBrand]: true, en, zh });
export const v = (text: string): Verbatim => ({ [verbatimBrand]: true, text });

/** Non-prose keys that stay plain strings in authoring objects. */
type NonLocalizedKey = "id" | "date" | "plate" | "evidence" | "file" | "hash" | "record" | "slug" | "href";

/**
 * Authoring shape of `T`: every free-form prose string must be wrapped in `t(en, zh)` or `v(literal)`
 * so forgetting to translate a field becomes a compile-time error. Literal unions stay literal.
 */
export type Source<T> = T extends string
  ? string extends T
    ? Pair | Verbatim
    : T
  : T extends readonly [infer A, infer B]
    ? readonly [Source<A>, Source<B>]
    : T extends readonly (infer Item)[]
      ? readonly Source<Item>[]
    : T extends object
      ? {
          readonly [K in keyof T]: K extends "file"
            ? string extends NonNullable<T[K]>
              ? T[K] | Pair
              : T[K]
            : K extends NonLocalizedKey
              ? T[K]
              : Source<T[K]>;
        }
      : T;

export function isPair(value: unknown): value is Pair {
  return typeof value === "object" && value !== null && pairBrand in value;
}

export function isVerbatim(value: unknown): value is Verbatim {
  return typeof value === "object" && value !== null && verbatimBrand in value;
}

/** Resolves a `Pair | Verbatim` directly when reading mixed records like routes or platforms. */
export const resolveText = (value: Pair | Verbatim, locale: Locale): string =>
  isPair(value) ? value[locale] : value.text;

/** What `localize` returns: each `Pair` / `Verbatim` collapses to a string and authoring-time `readonly` is dropped. */
export type Localized<S> = S extends Pair | Verbatim
  ? string
  : S extends readonly [infer A, infer B]
    ? [Localized<A>, Localized<B>]
    : S extends readonly (infer Item)[]
      ? Localized<Item>[]
      : S extends object
        ? { -readonly [K in keyof S]: Localized<S[K]> }
        : S;

/** Resolves every `Pair` and `Verbatim` inside `source` to one locale. */
export function localize<S>(source: S, locale: Locale): Localized<S> {
  const resolve = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(resolve);
    if (typeof value !== "object" || value === null) return value;
    if (isPair(value)) return value[locale];
    if (isVerbatim(value)) return value.text;
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, resolve(entry)]));
  };
  return resolve(source) as Localized<S>;
}
