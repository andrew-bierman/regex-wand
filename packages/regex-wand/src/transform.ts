import { createContext, runInContext } from "node:vm"
import { parse as parseAcorn } from "acorn"
import { createUnplugin } from "unplugin"
import * as regexWand from "./index.js"

type AstNode = {
	type: string
	start?: number
	end?: number
	[key: string]: unknown
}

type ImportSpecifierNode = AstNode & {
	importKind?: string
	imported?: { type: string; name?: string; value?: unknown }
	local?: { name?: string }
}

type ImportDeclarationNode = AstNode & {
	importKind?: string
	source?: { value?: unknown }
	specifiers?: ImportSpecifierNode[]
}

type Replacement = {
	end: number
	start: number
	value: string
}

type RegexWandImport = {
	end: number
	localNames: string[]
	start: number
}

type CallExpressionNode = AstNode & {
	callee?: AstNode
}

type MemberExpressionNode = AstNode & {
	computed?: boolean
	object?: AstNode & { name?: string }
	property?: AstNode & {
		name?: string
		value?: unknown
		expressions?: AstNode[]
		quasis?: Array<{ value?: { cooked?: string } }>
	}
}

type IdentifierNode = AstNode & { name?: string }

const REGEX_WAND_SPECIFIER = "regex-wand"
const WRAPPER_EXPORTS = new Set([
	"defineRegex",
	"createRegExp",
	"createExactRegExp",
	"createRegExpWithFlags",
	"createExactRegExpWithFlags",
])
const REGEX_WAND_CONTEXT = { ...regexWand } as Record<string, unknown>

export const RegexWandTransformPlugin = createUnplugin(() => {
	return {
		name: "RegexWandTransformPlugin",
		enforce: "post",
		transformInclude(id) {
			const queryIndex = id.indexOf("?")
			const pathname = queryIndex >= 0 ? id.slice(0, queryIndex) : id
			const search = queryIndex >= 0 ? id.slice(queryIndex) : ""
			const type = search ? new URLSearchParams(search).get("type") : null

			if (pathname.endsWith(".vue") && (!search || type === "script")) return true
			return /\.((c|m)?j|t)sx?$/.test(pathname)
		},
		transform(code) {
			if (!code.includes(REGEX_WAND_SPECIFIER)) return

			const ast = parseCode(code, this.parse) as AstNode
			const contextMap: Record<string, unknown> = {}
			const wrapperNames = new Set<string>()
			const namespaceNames = new Set<string>()
			const regexWandImports: RegexWandImport[] = []
			let hasRelevantImport = false

			walkAST(ast, (node) => {
				if (node.type !== "ImportDeclaration") return

				const declaration = node as ImportDeclarationNode
				if (declaration.source?.value !== REGEX_WAND_SPECIFIER) return
				if (declaration.importKind === "type") return

				hasRelevantImport = true
				const localNames: string[] = []
				let hasTypeOnlySpecifier = false
				for (const specifier of declaration.specifiers ?? []) {
					if (specifier.importKind === "type") {
						hasTypeOnlySpecifier = true
						continue
					}

					if (!specifier.local?.name) continue
					localNames.push(specifier.local.name)

					if (specifier.type === "ImportNamespaceSpecifier") {
						namespaceNames.add(specifier.local.name)
						contextMap[specifier.local.name] = regexWand
						continue
					}

					if (specifier.type !== "ImportSpecifier") continue

					const importedName = getImportedName(specifier)
					if (!importedName || !(importedName in regexWand)) continue

					contextMap[specifier.local.name] = REGEX_WAND_CONTEXT[importedName]
					if (WRAPPER_EXPORTS.has(importedName)) {
						wrapperNames.add(specifier.local.name)
					}
				}

				if (
					!hasTypeOnlySpecifier &&
					declaration.start != null &&
					declaration.end != null &&
					localNames.length
				) {
					regexWandImports.push({
						start: declaration.start,
						end: declaration.end,
						localNames,
					})
				}
			})

			if (!hasRelevantImport) return

			const context = createContext(contextMap)
			const replacements: Replacement[] = []

			walkASTWithScopes(ast, [], (node, scopes) => {
				if (node.type !== "CallExpression") return
				if (node.start == null || node.end == null) return

				const call = node as CallExpressionNode
				if (!isRegexWandBuilderCall(call, wrapperNames, namespaceNames)) return
				if (hasShadowedReference(call, scopes, contextMap)) return

				try {
					const value = runInContext(code.slice(node.start, node.end), context)
					if (!(value instanceof RegExp)) return

					replacements.push({
						start: node.start,
						end: node.end,
						value: createAdapterExpression(value, code),
					})
				} catch {
					// Match Magic Regex transform behavior: dynamic expressions are left alone.
				}
			})

			const callReplacements = filterNonOverlappingReplacements(replacements)
			if (callReplacements.length === 0) return

			const importRemovals = collectUnusedImportRemovals(
				code,
				regexWandImports,
				callReplacements,
			)
			return {
				code: applyReplacements(code, [...callReplacements, ...importRemovals]),
				map: null,
			}
		},
	}
})

export default RegexWandTransformPlugin

function walkAST(node: AstNode, enter: (node: AstNode) => void) {
	enter(node)

	for (const value of Object.values(node)) {
		if (!value || typeof value !== "object") continue

		if (Array.isArray(value)) {
			for (const child of value) {
				if (isAstNode(child)) walkAST(child, enter)
			}
			continue
		}

		if (isAstNode(value)) walkAST(value, enter)
	}
}

function walkASTWithScopes(
	node: AstNode,
	scopes: readonly Set<string>[],
	enter: (node: AstNode, scopes: readonly Set<string>[]) => void,
) {
	const bindings = new Set<string>()
	collectScopeBindings(node, bindings)

	const nextScopes = bindings.size > 0 ? [...scopes, bindings] : scopes
	enter(node, nextScopes)

	for (const value of Object.values(node)) {
		if (!value || typeof value !== "object") continue

		if (Array.isArray(value)) {
			for (const child of value) {
				if (isAstNode(child)) walkASTWithScopes(child, nextScopes, enter)
			}
			continue
		}

		if (isAstNode(value)) walkASTWithScopes(value, nextScopes, enter)
	}
}

function collectScopeBindings(node: AstNode, names: Set<string>) {
	if (
		node.type === "Program" ||
		node.type === "BlockStatement" ||
		node.type === "StaticBlock"
	) {
		for (const statement of (node.body as AstNode[] | undefined) ?? []) {
			collectLexicalStatementNames(statement, names)
		}
		if (node.type !== "BlockStatement") collectVarNames(node, names)
		return
	}

	if (node.type === "SwitchStatement") {
		for (const switchCase of (node.cases as AstNode[] | undefined) ?? []) {
			for (const statement of (switchCase.consequent as AstNode[] | undefined) ?? []) {
				collectLexicalStatementNames(statement, names)
			}
		}
		return
	}

	if (node.type === "ClassExpression") {
		const id = node.id as IdentifierNode | undefined
		if (id?.name) names.add(id.name)
		return
	}

	if (
		node.type === "FunctionDeclaration" ||
		node.type === "FunctionExpression" ||
		node.type === "ArrowFunctionExpression"
	) {
		if (node.type === "FunctionExpression") {
			const id = node.id as IdentifierNode | undefined
			if (id?.name) names.add(id.name)
		}

		for (const param of (node.params as AstNode[] | undefined) ?? []) {
			collectPatternNames(param, names)
		}
		collectVarNames(node.body as AstNode | undefined, names)
		return
	}

	if (node.type === "CatchClause") {
		collectPatternNames(node.param as AstNode | undefined, names)
		return
	}

	if (
		node.type === "ForStatement" ||
		node.type === "ForInStatement" ||
		node.type === "ForOfStatement"
	) {
		const declaration =
			node.type === "ForStatement"
				? (node.init as AstNode | undefined)
				: (node.left as AstNode | undefined)
		if (declaration?.type === "VariableDeclaration") {
			collectVariableDeclarationNames(declaration, names)
		}
	}
}

function collectVarNames(node: AstNode | undefined, names: Set<string>) {
	if (!node) return
	if (
		node.type === "FunctionDeclaration" ||
		node.type === "FunctionExpression" ||
		node.type === "ArrowFunctionExpression"
	) {
		return
	}
	if (node.type === "VariableDeclaration" && node.kind === "var") {
		collectVariableDeclarationNames(node, names)
	}

	for (const value of Object.values(node)) {
		if (!value || typeof value !== "object") continue

		if (Array.isArray(value)) {
			for (const child of value) {
				if (isAstNode(child)) collectVarNames(child, names)
			}
			continue
		}

		if (isAstNode(value)) collectVarNames(value, names)
	}
}

function collectLexicalStatementNames(statement: AstNode, names: Set<string>) {
	if (statement.type === "VariableDeclaration") {
		collectVariableDeclarationNames(statement, names)
		return
	}

	if (statement.type === "FunctionDeclaration" || statement.type === "ClassDeclaration") {
		const id = statement.id as IdentifierNode | undefined
		if (id?.name) names.add(id.name)
	}
}

function collectVariableDeclarationNames(node: AstNode, names: Set<string>) {
	for (const declarator of (node.declarations as AstNode[] | undefined) ?? []) {
		collectPatternNames(declarator.id as AstNode | undefined, names)
	}
}

function collectPatternNames(pattern: AstNode | undefined, names: Set<string>) {
	if (!pattern) return

	if (pattern.type === "Identifier") {
		const id = pattern as IdentifierNode
		if (id.name) names.add(id.name)
		return
	}

	if (pattern.type === "ObjectPattern") {
		for (const property of (pattern.properties as AstNode[] | undefined) ?? []) {
			if (property.type === "RestElement") {
				collectPatternNames(property.argument as AstNode | undefined, names)
			} else {
				collectPatternNames(property.value as AstNode | undefined, names)
			}
		}
		return
	}

	if (pattern.type === "ArrayPattern") {
		for (const element of (pattern.elements as Array<AstNode | null> | undefined) ?? []) {
			collectPatternNames(element ?? undefined, names)
		}
		return
	}

	if (pattern.type === "AssignmentPattern") {
		collectPatternNames(pattern.left as AstNode | undefined, names)
		return
	}

	if (pattern.type === "RestElement") {
		collectPatternNames(pattern.argument as AstNode | undefined, names)
	}
}

function hasShadowedReference(
	call: CallExpressionNode,
	scopes: readonly Set<string>[],
	contextMap: Record<string, unknown>,
) {
	if (scopes.length === 0) return false

	const names = new Set<string>()
	collectIdentifierNames(call, names)
	for (const name of names) {
		if (!(name in contextMap)) continue
		if (scopes.some((scope) => scope.has(name))) return true
	}
	return false
}

function collectIdentifierNames(node: AstNode, names: Set<string>) {
	if (node.type === "Identifier") {
		const id = node as IdentifierNode
		if (id.name) names.add(id.name)
		return
	}

	for (const value of Object.values(node)) {
		if (!value || typeof value !== "object") continue

		if (Array.isArray(value)) {
			for (const child of value) {
				if (isAstNode(child)) collectIdentifierNames(child, names)
			}
			continue
		}

		if (isAstNode(value)) collectIdentifierNames(value, names)
	}
}

function isAstNode(value: unknown): value is AstNode {
	return (
		typeof value === "object" &&
		value !== null &&
		"type" in value &&
		typeof (value as { type?: unknown }).type === "string"
	)
}

function parseCode(code: string, parse: (code: string) => unknown) {
	try {
		return parse(code)
	} catch (error) {
		if (
			!(error instanceof Error) ||
			!error.message.includes("Parse implementation is not set")
		) {
			throw error
		}
	}

	return parseAcorn(code, {
		ecmaVersion: "latest",
		sourceType: "module",
	})
}

function getImportedName(specifier: ImportSpecifierNode) {
	const imported = specifier.imported
	if (!imported) return undefined

	if (imported.type === "Identifier") return imported.name
	return typeof imported.value === "string" ? imported.value : undefined
}

function isRegexWandBuilderCall(
	call: CallExpressionNode,
	wrapperNames: Set<string>,
	namespaceNames: Set<string>,
) {
	const callee = call.callee
	if (!callee) return false

	if (callee.type === "Identifier") {
		return wrapperNames.has((callee as IdentifierNode).name ?? "")
	}

	if (callee.type !== "MemberExpression") return false

	const member = callee as MemberExpressionNode
	const propertyName = getMemberPropertyName(member)
	return (
		namespaceNames.has(member.object?.name ?? "") &&
		propertyName !== undefined &&
		WRAPPER_EXPORTS.has(propertyName)
	)
}

function getMemberPropertyName(member: MemberExpressionNode) {
	if (!member.computed) return member.property?.name

	const property = member.property
	if (!property) return undefined
	if (property.type === "Literal" && typeof property.value === "string") {
		return property.value
	}
	if (
		property.type === "TemplateLiteral" &&
		(!property.expressions || property.expressions.length === 0) &&
		property.quasis?.length === 1
	) {
		return property.quasis[0]?.value?.cooked
	}
	return undefined
}

function createAdapterExpression(value: RegExp, code: string) {
	const literal = value.toString()
	let variable = "__regexWandRegExp"
	while (hasIdentifier(code, variable)) variable += "_"
	return `/*#__PURE__*/ (() => { const ${variable} = ${literal}; return Object.assign(${variable}, { magic: ${literal}, ark: ${variable}, toRegExp: () => new RegExp(${variable}.source, ${variable}.flags) }) })()`
}

function filterNonOverlappingReplacements(replacements: Replacement[]) {
	const sorted = [...replacements].sort(
		(left, right) => left.start - right.start || right.end - left.end,
	)
	const result: Replacement[] = []
	let lastEnd = -1
	for (const replacement of sorted) {
		if (replacement.start < lastEnd) continue
		result.push(replacement)
		lastEnd = replacement.end
	}
	return result
}

function collectUnusedImportRemovals(
	code: string,
	imports: RegexWandImport[],
	callReplacements: Replacement[],
): Replacement[] {
	const analysisCode = blankRanges(code, [...imports, ...callReplacements])
	return imports
		.filter((declaration) =>
			declaration.localNames.every(
				(localName) => !hasIdentifier(analysisCode, localName),
			),
		)
		.map((declaration) => ({
			start: declaration.start,
			end: includeTrailingLineBreak(code, declaration.end),
			value: "",
		}))
}

function applyReplacements(code: string, replacements: Replacement[]) {
	let result = code
	for (const replacement of [...replacements].sort(
		(left, right) => right.start - left.start,
	)) {
		result =
			result.slice(0, replacement.start) +
			replacement.value +
			result.slice(replacement.end)
	}
	return result
}

function blankRanges(code: string, ranges: Array<{ end: number; start: number }>) {
	let result = code
	for (const range of ranges.sort((left, right) => right.start - left.start)) {
		result =
			result.slice(0, range.start) +
			" ".repeat(range.end - range.start) +
			result.slice(range.end)
	}
	return result
}

function hasIdentifier(code: string, identifier: string) {
	return new RegExp(`\\b${escapeRegExp(identifier)}\\b`).test(code)
}

function escapeRegExp(value: string) {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

function includeTrailingLineBreak(code: string, end: number) {
	if (code[end] === "\r" && code[end + 1] === "\n") return end + 2
	if (code[end] === "\n") return end + 1
	return end
}
