import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parse } from "acorn"
import { build } from "esbuild"
import { describe, expect, it } from "vitest"
import { RegexWandTransformPlugin } from "../src/transform.js"

type TransformHandler = (
	this: { parse: (code: string) => unknown },
	code: string,
	id: string,
) =>
	| Promise<{ code: string; map: null } | undefined>
	| { code: string; map: null }
	| undefined

const rawPlugin = RegexWandTransformPlugin.raw({}, { framework: "rollup", versions: {} })
if (Array.isArray(rawPlugin)) {
	throw new TypeError("RegexWandTransformPlugin should return a single plugin")
}

const transform = rawPlugin.transform
const transformInclude = rawPlugin.transformInclude
if (!transform) {
	throw new TypeError("RegexWandTransformPlugin must expose a transform hook")
}

const transformHandler: TransformHandler = (
	typeof transform === "function" ? transform : transform.handler
) as TransformHandler

describe("RegexWandTransformPlugin", () => {
	const context = {
		parse: (code: string) =>
			parse(code, {
				ecmaVersion: "latest",
				sourceType: "module",
			}),
	}

	it("compiles direct regex-wand builder calls while preserving adapter shape", async () => {
		const result = await transformHandler.call(
			context,
			`import { createExactRegExp, digit } from "regex-wand"

const route = createExactRegExp("/users/", digit.times.atLeast(1).as("userId"))
route.toRegExp()`,
			"route.ts",
		)

		expect(result?.code).toContain("Object.assign")
		expect(result?.code).toContain("ark: __regexWandRegExp")
		expect(result?.code).toContain("toRegExp")
		expect(result?.code).toContain("/^\\/users\\/(?<userId>\\d{1,})$/")
		expect(result?.code).not.toContain("createExactRegExp(")
		expect(result?.code).not.toContain('from "regex-wand"')
	})

	it("compiles object-shaped defineRegex calls", async () => {
		const result = await transformHandler.call(
			context,
			`import { defineRegex, digit } from "regex-wand"

const route = defineRegex({
  match: "exact",
  inputs: ["/users/", digit.times.atLeast(1).as("userId")],
})`,
			"object-api.ts",
		)

		expect(result?.code).toContain("/^\\/users\\/(?<userId>\\d{1,})$/")
		expect(result?.code).not.toContain("defineRegex(")
		expect(result?.code).not.toContain('from "regex-wand"')
	})

	it("emits executable adapters that preserve native RegExp behavior", async () => {
		const result = await transformHandler.call(
			context,
			`import { createExactRegExp, digit } from "regex-wand"

const route = createExactRegExp("/users/", digit.times.atLeast(1).as("userId"))`,
			"execute.ts",
		)

		expect(result?.code).toBeDefined()

		const executableCode = `${result?.code.replace(/^import .*$/m, "")}\nreturn route`
		const route = new Function(executableCode)() as RegExp & {
			ark: RegExp
			magic: RegExp
			toRegExp: () => RegExp
		}

		expect(route.test("/users/42")).toBe(true)
		expect(route.test("/teams/42")).toBe(false)
		expect(route.exec("/users/42")?.groups).toEqual({ userId: "42" })
		expect(route.ark).toBe(route)
		expect(route.magic).toBeInstanceOf(RegExp)
		expect(route.toRegExp()).not.toBe(route)
		expect(route.toRegExp().source).toBe(route.source)
	})

	it("runs through the esbuild host adapter", async () => {
		const workspace = await mkdtemp(join(tmpdir(), "regex-wand-esbuild-"))
		const entry = join(workspace, "entry.ts")

		try {
			await writeFile(
				entry,
				`import { createExactRegExp, digit } from "regex-wand"

export const route = createExactRegExp("/users/", digit.times.atLeast(1).as("userId"))
export const ok = route.test("/users/42")`,
			)

			const result = await build({
				entryPoints: [entry],
				bundle: true,
				format: "iife",
				globalName: "RegexWandBundle",
				platform: "node",
				write: false,
				plugins: [RegexWandTransformPlugin.esbuild()],
			})

			const bundled = result.outputFiles[0]?.text ?? ""
			const exports = new Function(`${bundled}\nreturn RegexWandBundle`)() as {
				ok: boolean
				route: RegExp & { ark: RegExp; magic: RegExp; toRegExp: () => RegExp }
			}

			expect(bundled).toContain("/^\\/users\\/(?<userId>\\d{1,})$/")
			expect(bundled).toContain("Object.assign")
			expect(bundled).not.toContain("createExactRegExp(")
			expect(exports.ok).toBe(true)
			expect(exports.route.exec("/users/42")?.groups).toEqual({ userId: "42" })
			expect(exports.route.ark).toBe(exports.route)
			expect(exports.route.toRegExp()).not.toBe(exports.route)
		} finally {
			await rm(workspace, { force: true, recursive: true })
		}
	})

	it("compiles namespaced builder calls", async () => {
		const result = await transformHandler.call(
			context,
			`import * as wand from "regex-wand"

const id = wand.createRegExp("id:", wand.digit.times.atLeast(1).grouped())`,
			"namespaced.ts",
		)

		expect(result?.code).toContain("/id:(\\d{1,})/")
		expect(result?.code).not.toContain("wand.createRegExp(")
		expect(result?.code).not.toContain('from "regex-wand"')
	})

	it("keeps mixed regex-wand imports when a runtime binding remains", async () => {
		const result = await transformHandler.call(
			context,
			`import { createRegExp, digit, fromMagic } from "regex-wand"

const id = createRegExp("id:", digit.times.atLeast(1).grouped())
export { fromMagic }`,
			"mixed.ts",
		)

		expect(result?.code).toContain('from "regex-wand"')
		expect(result?.code).toContain("fromMagic")
		expect(result?.code).not.toContain("createRegExp(")
	})

	it("compiles multiple calls from string-named import specifiers", async () => {
		const result = await transformHandler.call(
			context,
			`import { "createRegExp" as rx, digit } from "regex-wand"

const first = rx("id:", digit.times.atLeast(1).grouped())
const second = rx("slug")`,
			"multi.ts",
		)

		expect(result?.code.match(/Object\.assign/g)).toHaveLength(2)
		expect(result?.code).toContain("/id:(\\d{1,})/")
		expect(result?.code).toContain("/slug/")
	})

	it("leaves dynamic builder calls unchanged", async () => {
		const result = await transformHandler.call(
			context,
			`import { createRegExp } from "regex-wand"

const piece = "id:"
const id = createRegExp(piece)`,
			"dynamic.ts",
		)

		expect(result).toBeUndefined()
	})

	it("does not resolve unimported regex-wand exports from local variables", async () => {
		const result = await transformHandler.call(
			context,
			`import { defineRegex } from "regex-wand"

const word = "custom"
const char = "x"
const digit = "42"
const route = defineRegex({ inputs: [word, char, digit] })`,
			"unimported-collision.ts",
		)

		expect(result).toBeUndefined()
	})

	it("does not compile calls that reference shadowed parameters or locals", async () => {
		const result = await transformHandler.call(
			context,
			`import { createRegExp, digit, word } from "regex-wand"

function fromParam(digit) {
  return createRegExp(digit)
}

function fromLocal() {
  const word = "custom"
  return createRegExp(word)
}

const staticRoute = createRegExp("id:", digit.times.atLeast(1).grouped())`,
			"shadowed.ts",
		)

		expect(result?.code).toContain("/id:(\\d{1,})/")
		expect(result?.code).toContain("createRegExp(digit)")
		expect(result?.code).toContain("createRegExp(word)")
		expect(result?.code.match(/Object\.assign/g)).toHaveLength(1)
		expect(result?.code).toContain('from "regex-wand"')
	})

	it("does not compile calls through a shadowed namespace binding", async () => {
		const result = await transformHandler.call(
			context,
			`import * as wand from "regex-wand"

function shadow(wand) {
  return wand.createRegExp("ok")
}`,
			"shadowed-namespace.ts",
		)

		expect(result).toBeUndefined()
	})

	it("does not compile calls shadowed by switch cases or named class expressions", async () => {
		const result = await transformHandler.call(
			context,
			`import { createRegExp, digit } from "regex-wand"

function fromSwitch(value) {
  switch (value) {
    case 1:
      const digit = "local"
      return createRegExp(digit)
  }
}

function fromClassExpression() {
  const C = class digit {
    run() {
      return createRegExp(digit)
    }
  }
  return new C().run()
}

const staticRoute = createRegExp("id:", digit.times.atLeast(1).grouped())`,
			"switch-class-shadowed.ts",
		)

		expect(result?.code).toContain("/id:(\\d{1,})/")
		expect(result?.code.match(/Object\.assign/g)).toHaveLength(1)
		expect(result?.code.match(/createRegExp\(digit\)/g)).toHaveLength(2)
		expect(result?.code).toContain('from "regex-wand"')
	})

	it("applies call replacements and import removals in one original-coordinate pass", async () => {
		const result = await transformHandler.call(
			context,
			`const route = createExactRegExp("/users/", digit.times.atLeast(1).as("userId"))
import { createExactRegExp, digit } from "regex-wand"
export const ok = route.test("/users/42")`,
			"import-after-call.ts",
		)

		expect(result?.code).toContain("/^\\/users\\/(?<userId>\\d{1,})$/")
		expect(result?.code).toContain("export const ok = route.test")
		expect(result?.code).not.toContain("import ")
		expect(result?.code).not.toContain('from "regex-wand"')
		expect(result?.code.match(/Object\.assign/g)).toHaveLength(1)
	})

	it("cleans up imports whose local names collide with adapter temporaries", async () => {
		const regexAlias = await transformHandler.call(
			context,
			`import { createRegExp as regex } from "regex-wand"

const route = regex("id:42")`,
			"regex-alias.ts",
		)
		const internalAlias = await transformHandler.call(
			context,
			`import { createRegExp as __regexWandRegExp } from "regex-wand"

const route = __regexWandRegExp("id:42")`,
			"internal-alias.ts",
		)

		expect(regexAlias?.code).not.toContain("import ")
		expect(regexAlias?.code).not.toContain('from "regex-wand"')
		expect(regexAlias?.code).toContain("/id:42/")
		expect(internalAlias?.code).not.toContain("import ")
		expect(internalAlias?.code).not.toContain('from "regex-wand"')
		expect(internalAlias?.code).toContain("const __regexWandRegExp_ =")
		expect(internalAlias?.code).toContain("/id:42/")
	})

	it("replaces nested builder calls once using the outer call", async () => {
		const result = await transformHandler.call(
			context,
			`import { createExactRegExp, createRegExp } from "regex-wand"

const route = createRegExp("id:", String(createExactRegExp("a")))`,
			"nested.ts",
		)

		expect(result?.code.match(/Object\.assign/g)).toHaveLength(1)
		expect(result?.code).not.toContain("createExactRegExp(")
		expect(result?.code).not.toContain("createRegExp(")
		expect(result?.code).toContain("id:")
	})

	it("supports static computed namespace members but not dynamic ones", async () => {
		const staticResult = await transformHandler.call(
			context,
			`import * as wand from "regex-wand"

const route = wand["createExactRegExp"]("/users/", wand["digit"].times.atLeast(1).as("userId"))`,
			"computed.ts",
		)
		const dynamicResult = await transformHandler.call(
			context,
			`import * as wand from "regex-wand"

const key = "createRegExp"
const route = wand[key]("id:42")`,
			"computed-dynamic.ts",
		)

		expect(staticResult?.code).toContain("/^\\/users\\/(?<userId>\\d{1,})$/")
		expect(staticResult?.code).not.toContain('from "regex-wand"')
		expect(dynamicResult).toBeUndefined()
	})

	it("preserves type-only import declarations and specifiers", async () => {
		const parseWithTypeImport = (code: string) => {
			const ast = parse(code, {
				ecmaVersion: "latest",
				sourceType: "module",
			}) as unknown as {
				body: Array<{
					importKind?: string
					specifiers?: Array<{
						importKind?: string
						imported?: { name?: string }
					}>
					type: string
				}>
			}
			for (const node of ast.body) {
				if (node.type !== "ImportDeclaration") continue
				node.importKind = "type"
			}
			return ast
		}
		const parseWithTypeSpecifier = (code: string) => {
			const ast = parse(code, {
				ecmaVersion: "latest",
				sourceType: "module",
			}) as unknown as {
				body: Array<{
					specifiers?: Array<{
						importKind?: string
						imported?: { name?: string }
					}>
					type: string
				}>
			}
			for (const node of ast.body) {
				if (node.type !== "ImportDeclaration") continue
				for (const specifier of node.specifiers ?? []) {
					if (specifier.imported?.name === "WandRegExp") {
						specifier.importKind = "type"
					}
				}
			}
			return ast
		}

		const declarationOnly = await transformHandler.call(
			{ parse: parseWithTypeImport },
			`import { createRegExp } from "regex-wand"

const route = createRegExp("ok")`,
			"type-only.ts",
		)
		const mixedSpecifier = await transformHandler.call(
			{ parse: parseWithTypeSpecifier },
			`import { createRegExp, digit, WandRegExp } from "regex-wand"

const route = createRegExp("id:", digit.times.atLeast(1).grouped())`,
			"mixed-type.ts",
		)

		expect(declarationOnly).toBeUndefined()
		expect(mixedSpecifier?.code).toContain("/id:(\\d{1,})/")
		expect(mixedSpecifier?.code).toContain("WandRegExp")
		expect(mixedSpecifier?.code).toContain('from "regex-wand"')
		expect(mixedSpecifier?.code).not.toContain("createRegExp(")
	})

	it("ignores files without regex-wand imports or supported builders", async () => {
		const noImport = await transformHandler.call(
			context,
			`const packageName = "regex-wand"`,
			"plain.ts",
		)
		const unsupportedImport = await transformHandler.call(
			context,
			`import nope, { WandCompatibilityError } from "regex-wand"

const value = "ok"`,
			"types.ts",
		)

		expect(noImport).toBeUndefined()
		expect(unsupportedImport).toBeUndefined()
	})

	it("matches script files and Vue script blocks", () => {
		expect(transformInclude?.("example.ts")).toBe(true)
		expect(transformInclude?.("example.vue")).toBe(true)
		expect(transformInclude?.("example.vue?type=script")).toBe(true)
		expect(transformInclude?.("example.vue?type=style")).toBe(false)
		expect(transformInclude?.("example.css")).toBe(false)
	})
})
