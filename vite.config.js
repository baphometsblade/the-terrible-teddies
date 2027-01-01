import { existsSync, mkdirSync, readFileSync, renameSync } from "fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "path";
import { fileURLToPath, URL } from "url";
import { defineConfig } from "vite";
import { CHUNK_GZIP_BUDGETS, ENTRY_GZIP_BUDGET, chunkOverBudget, entryOverBudget, gzipLength, hashedAsset } from "./src/lib/entryBudget.js";

const require = createRequire(import.meta.url);
import react from "@vitejs/plugin-react";
import { siteUrlFrom, socialMetaTags } from "./src/lib/siteMeta.js";

// The display face is font-display: swap, so the wordmark can jump when
// Baloo 2 arrives. Preloading the woff2 starts that download with the
// document instead of after the stylesheet, which is the jump. woff stays
// a fallback for browsers that cannot read woff2; they are not preloaded.
export const preloadDisplayFont = () => ({
  name: "preload-display-font",
  transformIndexHtml: {
    order: "post",
    handler(_html, ctx) {
      const bundle = ctx?.bundle;
      if (!bundle) return;
      return Object.values(bundle)
        .filter((file) => file.type === "asset" && /baloo-2-latin-(?:600|800)-normal-[\w-]+\.woff2$/.test(file.fileName))
        .map((file) => ({
          tag: "link",
          injectTo: "head",
          attrs: {
            rel: "preload",
            as: "font",
            type: "font/woff2",
            href: `/${file.fileName}`,
            crossorigin: "anonymous",
            // The wordmark (800) is the landing's largest text. 600 is the
            // lede. High on the one that can be LCP, low on the other, so
            // they do not share the first packets equally.
            fetchpriority: file.fileName.includes("-800-") ? "high" : "low",
          },
        }));
    },
  },
});

// Warm the connection to Supabase while the entry chunk downloads. The first
// request (feature flags on the landing, the session and save on a returning
// device) otherwise pays DNS + TCP + TLS only after React has mounted:
// Lighthouse measured ~80 ms on the sign-in screen. supabase-js fetches
// without credentials, so the hint is `crossorigin` (anonymous) to match the
// pooled connection those CORS requests use. Only an https origin is hinted,
// and nothing is added when the build has no Supabase URL.
export const supabaseOrigin = (raw) => {
  try {
    const url = new URL(String(raw || ""));
    return url.protocol === "https:" ? url.origin : null;
  } catch {
    return null;
  }
};

export const preconnectSupabase = () => {
  let origin = null;
  return {
    name: "preconnect-supabase",
    configResolved(config) {
      origin = supabaseOrigin(config.env.VITE_SUPABASE_URL || process.env.VITE_SUPABASE_URL);
    },
    transformIndexHtml: () =>
      origin
        ? [{ tag: "link", injectTo: "head", attrs: { rel: "preconnect", href: origin, crossorigin: "" } }]
        : [],
  };
};

// The link preview's absolute URLs (og:url, og:image and its size and alt,
// twitter:image), injected into index.html from the site's address. Shared
// links got no picture from a relative og:image. With no address configured
// (VITE_SITE_URL, or Vercel's production domain) the tags use the game's
// public origin; an address that is set but is not an absolute http(s) URL
// fails the build. A plugin rather than %VITE_SITE_URL% in index.html: Vite
// leaves an undefined %VAR% in the page verbatim, which would ship a broken
// URL, and it keeps index.html's inline script, whose hash vercel.json pins,
// as it is. See src/lib/siteMeta.js.
// Source maps are generated so a crash can be read, and then taken out of
// dist/. Vite's `hidden` already omits the sourceMappingURL comment, so a
// browser will not ask for them; moving the files is what stops the host
// from serving them to anyone who guesses the name. sourcemaps/ is
// gitignored. When SENTRY_AUTH_TOKEN is set, @sentry/vite-plugin (last in
// the plugin list) uploads the maps and drops them from the bundle before
// this hook; this hook still moves any map file that is left behind.
export const hideSourceMaps = () => ({
  name: "hide-source-maps",
  apply: "build",
  writeBundle(outputOptions, bundle) {
    const outDir = outputOptions.dir;
    if (!outDir) return;
    const destRoot = resolve(outDir, "..", "sourcemaps");
    for (const fileName of Object.keys(bundle)) {
      if (!fileName.endsWith(".map")) continue;
      const from = resolve(outDir, fileName);
      if (!existsSync(from)) continue;
      const to = resolve(destRoot, fileName);
      mkdirSync(dirname(to), { recursive: true });
      renameSync(from, to);
    }
  },
});

// The error monitor, the vitals reporter and the game shell are dynamic
// imports. Naming their chunks and keeping them out of the entry's
// modulepreload list means the public landing does not download them.
// A chunk's own static imports (the shell's Supabase client) stay
// preloaded from that chunk, so they still start with it.

export function modulePreloadDeps(_filename, deps, context) {
  const dropMonitors = (dep) => !/\/(sentry|web-vitals|webVitals)-/.test(dep);
  if (context?.hostType === "html") {
    return deps.filter((dep) => /\/react-[^/]+\.js$/.test(dep));
  }
  return deps.filter(dropMonitors);
}

// Measured once the files are written. Vite's own generateBundle, which puts
// the list of chunks a lazy import preloads on the front of the entry, runs
// after a plugin's: a check there missed a few hundred gzipped bytes.
export const entryBudgetPlugin = () => ({
  name: "entry-budget",
  apply: "build",
  writeBundle(outputOptions, bundle) {
    const entries = Object.values(bundle).filter((file) => file.type === "chunk" && file.isEntry);
    const entry = entries.find((file) => /\/index-[^/]+\.js$/.test(file.fileName)
      || String(file.facadeModuleId || "").endsWith("main.jsx")) || entries[0];
    if (!entry) {
      this.error("entry budget: no entry chunk in the build");
      return;
    }
    const size = gzipLength(readFileSync(resolve(outputOptions.dir, entry.fileName)));
    if (entryOverBudget(size)) {
      this.error(`Entry chunk ${entry.fileName} is ${size} bytes gzip; the budget is ${ENTRY_GZIP_BUDGET}.`);
    }
    const names = Object.keys(bundle).map((fileName) => fileName.replace(/^assets\//, ""));
    const found = {};
    let anyBudgeted = false;
    for (const stem of Object.keys(CHUNK_GZIP_BUDGETS)) {
      const ext = stem === "style" ? "css" : "js";
      found[stem] = hashedAsset(names, stem, ext);
      if (found[stem]) anyBudgeted = true;
    }
    // The unit test feeds a stub bundle with only the entry. A real build
    // writes every budgeted chunk; if one of them is here, a missing sibling
    // is a renamed or dropped file and the budget would otherwise be skipped.
    if (!anyBudgeted) return;
    const appFile = hashedAsset(names, "App", "js");
    const boardFile = hashedAsset(names, "GameBoard", "js");
    if (appFile && boardFile) {
      const appCode = readFileSync(resolve(outputOptions.dir, "assets", appFile), "utf8");
      if (appCode.includes("import.meta.resolve")) {
        this.error("board prefetch: App still calls import.meta.resolve; Safari 15 cannot, and the address would miss the hashed chunk.");
      }
      if (!appCode.includes(boardFile)) {
        this.error(`board prefetch: App does not name ${boardFile}.`);
      }
    }
    for (const [stem, budget] of Object.entries(CHUNK_GZIP_BUDGETS)) {
      const ext = stem === "style" ? "css" : "js";
      const file = found[stem];
      if (!file) {
        this.error(`chunk budget: the build has no ${stem}-*.${ext}`);
        continue;
      }
      const gzip = gzipLength(readFileSync(resolve(outputOptions.dir, "assets", file)));
      if (chunkOverBudget(gzip, budget)) {
        this.error(`Chunk ${file} is ${gzip} bytes gzip; the budget is ${budget}.`);
      }
    }
  },
});

// Vite does not rewrite import.meta.resolve, and Safari 15 does not have it.
// The idle board warm-up writes that call; this puts the hashed chunk address
// in its place so the fetch hits the file the tap will import, without
// evaluating it (a failed import() is remembered on Safari).
export const rewriteBoardPrefetchPlugin = () => ({
  name: "rewrite-board-prefetch",
  apply: "build",
  enforce: "post",
  generateBundle(_options, bundle) {
    const board = Object.keys(bundle).find((fileName) => /(?:^|\/)GameBoard-[^/]+\.js$/.test(fileName));
    if (!board) return;
    const href = JSON.stringify(`/${board.replace(/^\//, "")}`);
    const resolveCall = /import\.meta\.resolve\((['"])\.\/(?:components\/)?GameBoard\/GameBoard\1\)/g;
    for (const file of Object.values(bundle)) {
      if (file.type !== "chunk" || typeof file.code !== "string") continue;
      if (!file.code.includes("import.meta.resolve")) continue;
      file.code = file.code.replace(resolveCall, href);
    }
  },
});

// Howler is deliberately not grouped: its only importer is sounds.js, which
// only GameBoard imports, so it stays in that chunk.
export const manualChunks = (id) => {
  if (!id.includes("node_modules")) return undefined;
  // React stays its own chunk. Left to chance, Rollup parked it inside the
  // Sentry and Framer chunks, and the age-gate entry had to import those
  // whole libraries just to call useState.
  if (
    id.includes("/node_modules/react/")
    || id.includes("/node_modules/react-dom/")
    || id.includes("/node_modules/scheduler/")
  ) return "react";
  if (id.includes("@sentry")) return "sentry";
  if (id.includes("web-vitals")) return "web-vitals";
  if (id.includes("framer-motion")) return "animations";
  if (id.includes("@radix-ui")) return "ui";
  if (id.includes("zustand")) return "state";
  if (id.includes("canvas-confetti")) return "effects";
  // The real Realtime client is only imported by src/lib/social/presence.js
  // (and the push runtime and Pub Brawl's client). Grouping every @supabase
  // package would pull that engine into the preloaded supabase chunk. Leave it
  // with the lazy import. realtime-js is built on @supabase/phoenix (the socket,
  // channel and presence classes), which matches the catch-all below too: left
  // out of this exemption it shipped ~26 kB (8 kB gzip) of websocket client on
  // every first paint, behind a stub that was meant to keep it off.
  if (
    id.includes("node_modules/@supabase/realtime-js")
    || id.includes("node_modules/@supabase/phoenix")
  ) return undefined;
  if (id.includes("@supabase")) return "supabase";
  return undefined;
};

export const socialMeta = () => {
  let tags = [];
  return {
    name: "social-meta",
    configResolved(config) {
      // Never empty: siteUrlFrom falls back to the public origin, and throws
      // on an address that is set but unusable.
      tags = socialMetaTags(siteUrlFrom({ ...process.env, ...config.env }));
    },
    transformIndexHtml: () => tags,
  };
};

// The entry client never opens a socket. Three modules do, and each gets the
// real client in its own lazy chunk (presence, the push runtime, the Pub
// Brawl client), so the ~85 kB engine stays out of first paint. A fourth
// module that needs Realtime has to be added to the list below.
const realtimeSplit = () => {
  const stub = fileURLToPath(new URL("./src/stubs/supabase-realtime.js", import.meta.url));
  return {
    name: "realtime-split",
    enforce: "pre",
    resolveId(id, importer) {
      if (id !== "@supabase/realtime-js") return null;
      const from = String(importer || "").replace(/\\/g, "/");
      if (
        from.includes("/src/lib/social/presence.js")
        || from.includes("/src/lib/push/runtime.js")
        || from.includes("/src/lib/pvp/client.js")
      ) return null;
      return stub;
    },
  };
};

// The release name the client and the source-map upload both use. An explicit
// VITE_SENTRY_RELEASE wins; otherwise the Vercel commit SHA. Empty off Vercel,
// so a local build does not invent a release the upload would not match.
export function sentryReleaseName(env = process.env) {
  const explicit = String(env.VITE_SENTRY_RELEASE ?? "").trim();
  if (explicit) return explicit;
  const sha = String(env.VERCEL_GIT_COMMIT_SHA ?? "").trim();
  return sha ? `terrible-teddies@${sha}` : "";
}

// Sentry's release and environment, from Vercel's build variables: the commit
// being built, and production / preview. An explicit VITE_ value wins, and a
// local build has neither (src/lib/sentry.js falls back to "production" and
// no release). The auth token is not defined here: it must never reach the
// client bundle.
export const sentryBuildEnv = (env = process.env) => ({
  "import.meta.env.VITE_SENTRY_RELEASE": JSON.stringify(sentryReleaseName(env)),
  "import.meta.env.VITE_SENTRY_ENVIRONMENT": JSON.stringify(
    String(env.VITE_SENTRY_ENVIRONMENT || env.VERCEL_ENV || "").trim()
  ),
  // The SDK's own debug logger, compiled out.
  __SENTRY_DEBUG__: "false",
});

// Source-map upload settings. Null unless SENTRY_AUTH_TOKEN is set, which is
// the only signal that turns the Vite plugin on. Org defaults to the US
// Sentry org; the project slug can be overridden when the project is created.
export function sentryUploadSettings(env = process.env) {
  const authToken = String(env.SENTRY_AUTH_TOKEN ?? "").trim();
  if (!authToken) return null;
  const org = String(env.SENTRY_ORG || "matrix-monster").trim();
  const project = String(env.SENTRY_PROJECT || "terrible-teddies").trim();
  if (!org || !project) return null;
  const release = sentryReleaseName(env);
  return {
    org,
    project,
    authToken,
    url: String(env.SENTRY_URL || "https://us.sentry.io").trim().replace(/\/$/, ""),
    telemetry: false,
    release: {
      name: release || undefined,
      // The client sets release itself (VITE_SENTRY_RELEASE). Injecting it
      // again rewrites the age-gate entry on every commit.
      inject: false,
    },
    sourcemaps: {
      // Hidden maps are generated by Vite. Delete drops them from dist after
      // they have been staged for upload, so the host never serves them.
      delete: true,
    },
  };
}

// The plugin factory is injected so tests can prove a missing token never
// constructs it. Production passes sentryVitePlugin, and only when the
// settings above are non-null.
export function sentryUploadPlugins(env = process.env, factory) {
  const settings = sentryUploadSettings(env);
  if (!settings || typeof factory !== "function") return [];
  const created = factory(settings);
  return Array.isArray(created) ? created : [created];
}

// Loaded only when a token is present, so a normal build or test run never
// imports the uploader and never talks to Sentry. require() keeps the Vite
// config a plain object (src/buildTarget.test.js reads it).
function loadSentryUploader() {
  if (!String(process.env.SENTRY_AUTH_TOKEN ?? "").trim()) return [];
  const { sentryVitePlugin } = require("@sentry/vite-plugin");
  return sentryUploadPlugins(process.env, sentryVitePlugin);
}

// https://vitejs.dev/config/
export default defineConfig({
  define: sentryBuildEnv(),
  server: {
    host: "::",
    port: "8080",
  },
  // The Sentry plugin is last on purpose: it stages source maps in
  // generateBundle and uploads them in writeBundle, after hideSourceMaps.
  plugins: [react(), socialMeta(), preloadDisplayFont(), preconnectSupabase(), hideSourceMaps(), realtimeSplit(), rewriteBoardPrefetchPlugin(), entryBudgetPlugin(), ...loadSentryUploader()],
  resolve: {
    alias: [
      {
        find: "@",
        replacement: fileURLToPath(new URL("./src", import.meta.url)),
      },
      // supabase-js statically imports Realtime and Storage and constructs both
      // in its constructor, so they ship in the entry chunk whether or not the
      // app uses them. This one never opens a channel or touches a bucket — it
      // uses auth, .from() and .rpc() and nothing else — so both were dead
      // weight on every first paint. Measured: -84.66 kB raw / -22.88 kB gzip.
      //
      // Stubbed rather than replacing the supabase-js facade with hand-wired
      // GoTrueClient + PostgrestClient: that rewrite would mean reimplementing
      // _handleTokenChanged, which swaps the PostgREST Authorization header on
      // every auth change. Get that subtly wrong and RPCs fall back to the anon
      // key, breaking every auth.uid()-guarded function — and the e2e suite
      // stubs the network, so it would not catch it. Stubbing leaves all of
      // that machinery untouched.
      //
      // src/stubs/supabase-stubs.test.js fails the build if a supabase-js
      // upgrade starts importing a name the stubs do not export.
      //
      // Realtime is not an alias at all: the `realtime-split` plugin above
      // resolves `@supabase/realtime-js` to the stub for every importer
      // except three, which get the real package from node_modules. Those are
      // friends presence (src/lib/social/presence.js), the push runtime
      // (src/lib/push/runtime.js) and Pub Brawl's src/lib/pvp/client.js, all
      // loaded after sign-in. A fourth importer would get the stub, which
      // throws on its first channel, with no build error: add it to that
      // list, and check what the entry chunk gains.
      {
        find: "@supabase/storage-js",
        replacement: fileURLToPath(new URL("./src/stubs/supabase-storage.js", import.meta.url)),
      },
    ],
  },
  build: {
    // Vite 7's default is Baseline Widely Available (Safari 16). iOS 15 is
    // still in the field, and a syntax it cannot parse fails the module
    // before React mounts — the loader never leaves. safari15 is the floor
    // esbuild will downlevel to. It does not polyfill methods; those are
    // avoided in shipped source (see safeStorage and DailyRewards).
    target: 'safari15',
    cssTarget: 'safari15',
    // One stylesheet, loaded with the page. Split, a lazy screen's own CSS is
    // a second file that can fail to arrive, and Vite asks for it only once:
    // after a dropped connection the board opened on Try again (lazyRetry.js)
    // without its hit shake and crit numbers. It was 0.4 kB gzip.
    cssCodeSplit: false,
    sourcemap: "hidden",
    modulePreload: {
      resolveDependencies: modulePreloadDeps,
    },
    rollupOptions: {
      output: {
        manualChunks,
      },
    },
    chunkSizeWarningLimit: 600,
  },
});
