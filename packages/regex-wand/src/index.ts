import type { Regex, regex } from "arkregex"
import {
	createRegExp as createMagicRegExp,
	type Flag,
	type Input,
	type MagicRegExp,
	exactly as magicExactly,
} from "magic-regexp"

export type { Flag, Input, MagicRegExp } from "magic-regexp"
export {
	anyOf,
	carriageReturn,
	caseInsensitive,
	char,
	charIn,
	charNotIn,
	digit,
	dotAll,
	exactly,
	global,
	letter,
	linefeed,
	maybe,
	multiline,
	not,
	oneOrMore,
	sticky,
	tab,
	unicode,
	whitespace,
	withIndices,
	word,
	wordBoundary,
	wordChar,
} from "magic-regexp"

export type MagicInput = string | Input<string, string, (string | undefined)[]>
/** All native RegExp flags, including `v` (unicodeSets), which Magic Regex 0.11 does not expose. */
export type WandFlag = "d" | "g" | "i" | "m" | "s" | "u" | "v" | "y"
/** The `v` (unicodeSets) flag, as a literal so flag inference stays precise. */
export const unicodeSets = "v" as const satisfies WandFlag
export type MagicFlagInput =
	| WandFlag
	| readonly WandFlag[]
	| ReadonlySet<WandFlag>
	| string
export type RegexMatchMode = "contains" | "exact"
type ArkFlags =
	`${"d" | ""}${"g" | ""}${"i" | ""}${"m" | ""}${"s" | ""}${"u" | "v" | ""}${"y" | ""}`
type IndexedCaptures = Array<string | undefined>
type NamedCaptures = Record<string, string | undefined>

export type InferPattern<R> = R extends { readonly infer: infer Pattern } ? Pattern : never
export type InferCaptures<R> =
	R extends { readonly inferCaptures: infer Captures } ? Captures : never
export type InferNamedCaptures<R> =
	R extends { readonly inferNamedCaptures: infer Names } ? Names : never
export type InferFlags<R> = R extends { readonly flags: infer Flags } ? Flags : never

type MagicFromInputs<Inputs extends readonly MagicInput[]> = ReturnType<
	typeof createMagicRegExp<[...Inputs]>
>

type MagicLiteral<R> =
	R extends MagicRegExp<infer Value, string, (string | undefined)[], string>
		? Value
		: never

type CountFlag<Flags extends string, Target extends string, Acc extends unknown[] = []> =
	Flags extends `${infer First}${infer Rest}`
		? First extends Target
			? CountFlag<Rest, Target, [...Acc, 1]>
			: CountFlag<Rest, Target, Acc>
		: Acc["length"]

type HasFlag<Flags extends string, Candidate extends string> = Flags extends `${string}${Candidate}${string}` ? true : false

type FlagProblem<Flags extends string> = HasFlag<Flags, "u"> extends true
	? HasFlag<Flags, "v"> extends true
		? WandCompatibilityError<"Flags 'u' and 'v' are mutually exclusive", Flags>
		: never
	: CountFlag<Flags, "d"> extends 0 | 1
		? CountFlag<Flags, "g"> extends 0 | 1
			? CountFlag<Flags, "i"> extends 0 | 1
				? CountFlag<Flags, "m"> extends 0 | 1
					? CountFlag<Flags, "s"> extends 0 | 1
						? CountFlag<Flags, "u"> extends 0 | 1
							? CountFlag<Flags, "v"> extends 0 | 1
								? CountFlag<Flags, "y"> extends 0 | 1
									? never
									: WandCompatibilityError<"Duplicate flag in flag string", Flags>
								: WandCompatibilityError<"Duplicate flag in flag string", Flags>
							: WandCompatibilityError<"Duplicate flag in flag string", Flags>
						: WandCompatibilityError<"Duplicate flag in flag string", Flags>
					: WandCompatibilityError<"Duplicate flag in flag string", Flags>
				: WandCompatibilityError<"Duplicate flag in flag string", Flags>
			: WandCompatibilityError<"Duplicate flag in flag string", Flags>
		: WandCompatibilityError<"Duplicate flag in flag string", Flags>

type HasDuplicateFlag<Flags extends readonly unknown[]> =
	Flags extends readonly [infer Head, ...infer Rest]
		? Head extends Rest[number]
			? true
			: HasDuplicateFlag<Rest>
		: false

type HasBothUnicodeFlags<Flags extends readonly unknown[]> =
	[Extract<Flags[number], "u">] extends [never]
		? false
		: [Extract<Flags[number], "v">] extends [never]
			? false
			: true

type FlagProblemForTuple<Flags extends readonly Flag[]> =
	HasDuplicateFlag<Flags> extends true
		? WandCompatibilityError<
				"Duplicate flag in flag array",
				`${Flags[number] & string}`
			>
		: HasBothUnicodeFlags<Flags> extends true
			? WandCompatibilityError<
					"Flags 'u' and 'v' are mutually exclusive",
					`${Flags[number] & string}`
				>
			: never

type FlagProblemForUnion<Union extends string> =
	[Extract<Union, "u">] extends [never]
		? never
		: [Extract<Union, "v">] extends [never]
			? never
			: WandCompatibilityError<
					"Flags 'u' and 'v' are mutually exclusive",
					Union
				>

type FlagProblemForInput<Flags extends MagicFlagInput> =
	Flags extends string
		? FlagProblem<Flags>
		: Flags extends readonly Flag[]
			? FlagProblemForTuple<Flags>
			: Flags extends ReadonlySet<infer Union extends Flag>
				? FlagProblemForUnion<Union>
				: never

type AreRegexFlags<Flags extends string> = Flags extends ""
	? true
	: Flags extends `${infer First}${infer Rest}`
		? First extends WandFlag
			? AreRegexFlags<Rest>
			: false
		: false

type FlagTextIfPresent<Flags extends string, Candidate extends WandFlag> =
	Flags extends `${string}${Candidate}${string}` ? Candidate : ""

type NormalizeRegexFlags<Flags extends string> = AreRegexFlags<Flags> extends true
	? FlagProblem<Flags> extends infer Problem
		? [Problem] extends [never]
			? `${FlagTextIfPresent<Flags, "d">}${FlagTextIfPresent<Flags, "g">}${FlagTextIfPresent<Flags, "i">}${FlagTextIfPresent<Flags, "m">}${FlagTextIfPresent<Flags, "s">}${FlagTextIfPresent<Flags, "u">}${FlagTextIfPresent<Flags, "v">}${FlagTextIfPresent<Flags, "y">}`
			: Problem
		: never
	: never

/**
 * Escape-pair-aware scan of a Magic Regex literal body. A backslash always
 * consumes the next character as one pair, so `\\` before the closing `/`
 * is a literal backslash, not an escaped slash. A `/` inside a character
 * class does not terminate the literal, and `\\]` does not close a class.
 */
type SplitMagicBody<
	Rest extends string,
	Source extends string = "",
	InClass extends boolean = false,
> = Rest extends `\\${infer After}`
	? After extends `${infer Escaped}${infer Tail}`
		? Escaped extends "/"
			? SplitMagicBody<Tail, `${Source}/`, InClass>
			: SplitMagicBody<Tail, `${Source}\\${Escaped}`, InClass>
		: never
	: Rest extends `/${infer Flags}`
		? InClass extends true
			? SplitMagicBody<Flags, `${Source}/`, InClass>
			: NormalizeRegexFlags<Flags> extends infer Normalized
				? Normalized extends string
					? [source: Source, flags: Normalized & ArkFlags]
					: Normalized
				: never
		: Rest extends `[${infer Tail}`
			? SplitMagicBody<Tail, `${Source}[`, true>
			: Rest extends `]${infer Tail}`
				? SplitMagicBody<Tail, `${Source}]`, false>
				: Rest extends `${infer First}${infer Tail}`
					? SplitMagicBody<Tail, `${Source}${First}`, InClass>
					: never

/**
 * Splits Magic Regex's type-level literal form into the source and flags that
 * ArkRegex expects.
 *
 * Magic Regex models compiled values as strings like `"/source/flags"`. This
 * helper preserves escaped forward slashes in the source so adapter types do not
 * split on `\/` inside a pattern.
 */
export type RegexParts<Value extends string> = Value extends `/${infer Body}`
	? SplitMagicBody<Body>
	: never

/**
 * Readable strict-mode marker returned when a Magic Regex value cannot be
 * converted into an ArkRegex-typed value.
 *
 * The adapter still works at runtime for native `RegExp` syntax supported by the
 * JavaScript engine. This type exists so library users do not silently lose the
 * ArkRegex type benefit when the type-level parser cannot prove compatibility.
 */
export type WandCompatibilityError<
	Reason extends string,
	Pattern extends string = string,
> = {
	readonly __regexWandCompatibilityError__: `${Reason}: ${Pattern}`
}

type WandExtractionError<R> = WandCompatibilityError<
	"Expected Magic Regex literal /source/flags",
	MagicLiteral<R>
>

type WandParseError<Source extends string> = WandCompatibilityError<
	"ArkRegex could not infer this pattern",
	Source
>

type ArkFromMagic<R> = [RegexParts<MagicLiteral<R>>] extends [never]
	? WandExtractionError<R>
	: RegexParts<MagicLiteral<R>> extends [
				infer Source extends string,
				infer FlagText extends ArkFlags,
			]
		? regex.parse<Source, FlagText> extends Regex
			? regex.parse<Source, FlagText>
			: WandParseError<Source>
		: WandExtractionError<R>

type FlagIfPresent<Flags extends readonly Flag[], Candidate extends string> =
	Extract<Flags[number], Candidate> extends never ? "" : Candidate

type CanonicalFlags<Flags extends readonly Flag[]> =
	`${FlagIfPresent<Flags, "d">}${FlagIfPresent<Flags, "g">}${FlagIfPresent<Flags, "i">}${FlagIfPresent<Flags, "m">}${FlagIfPresent<Flags, "s">}${FlagIfPresent<Flags, "u">}${FlagIfPresent<Flags, "v">}${FlagIfPresent<Flags, "y">}`

type FlagTextFromUnion<Flags extends string> =
	`${Extract<Flags, "d"> extends never ? "" : "d"}${Extract<Flags, "g"> extends never ? "" : "g"}${Extract<Flags, "i"> extends never ? "" : "i"}${Extract<Flags, "m"> extends never ? "" : "m"}${Extract<Flags, "s"> extends never ? "" : "s"}${Extract<Flags, "u"> extends never ? "" : "u"}${Extract<Flags, "v"> extends never ? "" : "v"}${Extract<Flags, "y"> extends never ? "" : "y"}`

type FlagTextFromInput<Flags extends MagicFlagInput> = Flags extends string
	? NormalizeRegexFlags<Flags>
	: Flags extends readonly Flag[]
		? CanonicalFlags<Flags>
		: Flags extends ReadonlySet<infer FlagUnion extends Flag>
			? FlagTextFromUnion<FlagUnion>
			: Flags extends Flag
				? Flags
				: never

type FlagUnionFromInput<Flags extends MagicFlagInput> = Flags extends string
	? NormalizeRegexFlags<Flags> extends infer FlagText extends string
		? FlagText extends `${infer First}${infer Rest}`
			? First | FlagUnionFromInput<Rest>
			: never
		: never
	: Flags extends readonly Flag[]
		? Flags[number]
		: Flags extends ReadonlySet<infer FlagUnion extends Flag>
			? FlagUnion
			: Flags extends Flag
				? Flags
				: never

type WithFlags<R, Flags extends readonly Flag[]> =
	R extends MagicRegExp<
		`/${infer Source}/`,
		infer Groups extends string,
		infer Captures extends (string | undefined)[],
		string
	>
		? MagicRegExp<`/${Source}/${CanonicalFlags<Flags>}`, Groups, Captures, Flags[number]>
		: never

type WithFlagInput<R, Flags extends MagicFlagInput> =
	R extends MagicRegExp<
		`/${infer Source}/`,
		infer Groups extends string,
		infer Captures extends (string | undefined)[],
		string
	>
		? MagicRegExp<
				`/${Source}/${FlagTextFromInput<Flags>}`,
				Groups,
				Captures,
				FlagUnionFromInput<Flags>
			>
		: never

type Anchored<R> =
	R extends MagicRegExp<
		`/${infer Source}/`,
		infer Groups extends string,
		infer Captures extends (string | undefined)[],
		string
	>
		? MagicRegExp<`/^${Source}$/`, Groups, Captures, never>
		: never

export type DefineRegexOptions<
	Inputs extends readonly MagicInput[] = readonly MagicInput[],
	Match extends RegexMatchMode = RegexMatchMode,
	Flags extends MagicFlagInput | undefined = MagicFlagInput | undefined,
> =
	| {
			/**
			 * Magic Regex-compatible inputs. Plain strings are escaped and Magic Regex
			 * fragments keep their capture, group, and composition behavior.
			 */
			readonly inputs: Inputs
			/** Alias for `inputs`; use one of `inputs` or `pattern`. */
			readonly pattern?: never
			/**
			 * `contains` keeps Magic Regex's default search-style behavior. `exact` adds
			 * start/end anchors at runtime and in the inferred type.
			 */
			readonly match?: Match
			/** Native RegExp flags as Magic Regex helpers, an array/Set, or a flag string. */
			readonly flags?: Flags
	  }
	| {
			/** Alias for `inputs` for teams that prefer domain wording. */
			readonly pattern: Inputs
			readonly inputs?: never
			readonly match?: Match
			readonly flags?: Flags
	  }

type DefineRegexBase<
	Inputs extends readonly MagicInput[],
	Options extends { readonly match?: RegexMatchMode },
> = Options extends { readonly match: "exact" }
	? Anchored<MagicFromInputs<Inputs>>
	: MagicFromInputs<Inputs>

type DefineRegexInputs<Options extends DefineRegexOptions> = Options extends {
	readonly inputs: infer Inputs extends readonly MagicInput[]
}
	? Inputs
	: Options extends { readonly pattern: infer Inputs extends readonly MagicInput[] }
		? Inputs
		: never

type DefineRegexMagic<Options extends DefineRegexOptions> =
	DefineRegexInputs<Options> extends infer Inputs extends readonly MagicInput[]
		? Options extends { readonly flags: infer Flags extends MagicFlagInput }
			? WithFlagInput<DefineRegexBase<Inputs, Options>, Flags>
			: DefineRegexBase<Inputs, Options>
		: never

export type WandManualContext = {
	flags?: ArkFlags
	captures?: IndexedCaptures
	names?: NamedCaptures
}
type EmptyManualContext = { flags?: never; captures?: never; names?: never }

export type WandRegExp<
	R extends MagicRegExp<string, string, (string | undefined)[], string>,
> = ArkFromMagic<R> & {
	/** The original Magic Regex value used to produce this adapter result. */
	readonly magic: R
	/** Alias to the ArkRegex-powered result for explicit interop. */
	readonly ark: ArkFromMagic<R>
	/** Create a plain native `RegExp` with the same source and flags. */
	toRegExp(): RegExp
}

/**
 * Adapt an existing Magic Regex value into a `WandRegExp`.
 *
 * Prefer `defineRegex` for new code. Use this when a project already has a
 * Magic Regex value and wants ArkRegex-powered types at the final compiled
 * boundary.
 */
export function fromMagic<
	const R extends MagicRegExp<string, string, (string | undefined)[], string>,
>(magic: R): WandRegExp<R> {
	const ark = new RegExp(magic.source, magic.flags) as unknown as ArkFromMagic<R>

	return Object.assign(ark, {
		magic,
		ark,
		toRegExp: () => new RegExp(magic.source, magic.flags),
	}) as WandRegExp<R>
}

/**
 * Adapt an existing Magic Regex value and manually provide ArkRegex result
 * types.
 *
 * This mirrors ArkRegex's `regex.as` escape hatch for expressions that are valid
 * at runtime but too complex or dynamic for type-level inference.
 */
export function fromMagicAs<
	const Pattern extends string,
	const Context extends WandManualContext = EmptyManualContext,
	const R extends MagicRegExp<
		string,
		string,
		(string | undefined)[],
		string
	> = MagicRegExp<string, string, (string | undefined)[], string>,
>(magic: R): WandRegExp<R> & Regex<Pattern, Context> {
	return fromMagic(magic) as WandRegExp<R> & Regex<Pattern, Context>
}

/**
 * Compile a readable object-shaped regex definition.
 *
 * This is the recommended high-level API when you want named options instead of
 * positional builder arguments. It uses the same Magic Regex construction and
 * ArkRegex-powered adapter as the lower-level helpers.
 */
export function defineRegex<const Options extends DefineRegexOptions>(
	options: Options,
): WandRegExp<DefineRegexMagic<Options>>
export function defineRegex(options: DefineRegexOptions): unknown {
	const { flags, match = "contains" } = options
	const inputs =
		(options as { readonly inputs?: readonly MagicInput[] }).inputs ??
		(options as { readonly pattern?: readonly MagicInput[] }).pattern
	if (!inputs) {
		throw new TypeError("defineRegex requires either `inputs` or `pattern`")
	}

	if (flags !== undefined) {
		return match === "exact"
			? createExactRegExpWithFlags(inputs, flags)
			: createRegExpWithFlags(inputs, flags)
	}

	return match === "exact" ? createExactRegExp(...inputs) : createRegExp(...inputs)
}

/**
 * Compile Magic Regex inputs into an ArkRegex-powered contains-style `RegExp`.
 *
 * This mirrors Magic Regex authoring: strings are escaped by Magic Regex, and
 * Magic Regex fragments keep their original composition behavior.
 */
export function createRegExp<const Inputs extends readonly MagicInput[]>(
	...inputs: Inputs
): WandRegExp<MagicFromInputs<Inputs>>
export function createRegExp<const Inputs extends readonly MagicInput[]>(
	...inputs: Inputs
) {
	return fromMagic(createMagicRegExp(...inputs))
}

/**
 * Compile Magic Regex inputs with explicit flags.
 *
 * `inputs` is a tuple so the remaining parameters can stay reserved for Magic
 * Regex flag helpers while preserving literal flag order in the return type.
 */
export function createRegExpWithFlags<
	const Inputs extends readonly MagicInput[],
	const Flags extends readonly Flag[],
>(inputs: Inputs, ...flags: Flags): WandRegExp<WithFlags<MagicFromInputs<Inputs>, Flags>>
export function createRegExpWithFlags<
	const Inputs extends readonly MagicInput[],
	const Flags extends MagicFlagInput,
>(inputs: Inputs, flags: Flags): WandRegExp<WithFlagInput<MagicFromInputs<Inputs>, Flags>>
export function createRegExpWithFlags(
	inputs: readonly MagicInput[],
	...flags: readonly MagicFlagInput[]
): unknown {
	const flagInput = normalizeFlagInput(flags)
	const magic = createMagicRegExpWithFlagInput(inputs, flagInput)
	return fromMagic(magic)
}

/**
 * Compile Magic Regex inputs into an ArkRegex-powered exact-match `RegExp`.
 *
 * Use this when `test()` should narrow the tested string to the inferred pattern
 * type without surrounding `${string}`.
 */
export function createExactRegExp<const Inputs extends readonly MagicInput[]>(
	...inputs: Inputs
): WandRegExp<Anchored<MagicFromInputs<Inputs>>>
export function createExactRegExp<const Inputs extends readonly MagicInput[]>(
	...inputs: Inputs
) {
	return fromMagic(
		createMagicRegExp(
			magicExactly(...inputs)
				.at.lineStart()
				.at.lineEnd(),
		),
	)
}

/**
 * Compile Magic Regex inputs into an exact-match `RegExp` with explicit flags.
 */
export function createExactRegExpWithFlags<
	const Inputs extends readonly MagicInput[],
	const Flags extends readonly Flag[],
>(
	inputs: Inputs,
	...flags: Flags
): WandRegExp<WithFlags<Anchored<MagicFromInputs<Inputs>>, Flags>>
export function createExactRegExpWithFlags<
	const Inputs extends readonly MagicInput[],
	const Flags extends MagicFlagInput,
>(
	inputs: Inputs,
	flags: Flags,
): WandRegExp<WithFlagInput<Anchored<MagicFromInputs<Inputs>>, Flags>>
export function createExactRegExpWithFlags(
	inputs: readonly MagicInput[],
	...flags: readonly MagicFlagInput[]
): unknown {
	const anchored = magicExactly(...inputs)
		.at.lineStart()
		.at.lineEnd()
	const flagInput = normalizeFlagInput(flags)
	const magic = createMagicRegExpWithFlagInput([anchored], flagInput)

	return fromMagic(magic)
}

function normalizeFlagInput(flags: readonly MagicFlagInput[]): readonly Flag[] {
	const normalized: Flag[] = []
	for (const candidate of flags) {
		if (typeof candidate === "string") {
			normalized.push(...(candidate.split("") as Flag[]))
			continue
		}

		if (isIterable(candidate)) {
			for (const flag of candidate) normalized.push(flag as Flag)
			continue
		}

		normalized.push(candidate as Flag)
	}
	return normalized
}

function isIterable(value: unknown): value is Iterable<unknown> {
	return (
		(typeof value === "object" || typeof value === "function") &&
		value !== null &&
		typeof (value as { [Symbol.iterator]?: unknown })[Symbol.iterator] === "function"
	)
}

function createMagicRegExpWithFlagInput(
	inputs: readonly MagicInput[],
	flagInput: readonly Flag[],
) {
	return (
		createMagicRegExp as (
			...inputs: readonly [...MagicInput[], MagicFlagInput]
		) => MagicRegExp<string, string, (string | undefined)[], string>
	)(...inputs, flagInput)
}
