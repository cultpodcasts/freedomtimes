/** Stand-ins for the `virtual:emdash/*` modules Vite generates, so tests can run EmDash's runtime. */
const STUBS = {
	'virtual:emdash/build': 'export const devServer = false;',
	'virtual:emdash/config': 'export default {};',
	'virtual:emdash/dialect': 'export const createDialect = undefined; export const executeCollectionDeletionGuard = undefined;',
	'virtual:emdash/env': 'export const env = {};',
	'virtual:emdash/object-cache': 'export const createObjectCache = undefined;',
	'virtual:emdash/seed': 'export const seed = null; export const userSeed = null;',
	'virtual:emdash/wait-until': 'export const waitUntil = undefined;',
};

export async function resolve(specifier, context, nextResolve) {
	const source = STUBS[specifier];
	if (source === undefined) return nextResolve(specifier, context);
	return { shortCircuit: true, url: `data:text/javascript,${encodeURIComponent(source)}` };
}

/** Vite also defines `import.meta.env`, which EmDash reads. */
export async function load(url, context, nextLoad) {
	const result = await nextLoad(url, context);
	if (!url.includes('/node_modules/emdash/dist/') || result.source == null) return result;
	const source = result.source.toString();
	if (!source.includes('import.meta.env')) return result;
	return { ...result, source: `import.meta.env ??= { DEV: false, PROD: true };\n${source}` };
}
