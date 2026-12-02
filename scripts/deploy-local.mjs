import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";

function parseArgs(argv) {
  const vaults = [];
  let enable = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--vault" && argv[i + 1]) {
      vaults.push(argv[++i]);
    } else if (arg.startsWith("--vault=")) {
      vaults.push(arg.slice("--vault=".length));
    } else if (arg === "--enable") {
      enable = true;
    }
  }

  if (vaults.length === 0 && process.env.OBSIDIAN_TEST_VAULT) {
    vaults.push(process.env.OBSIDIAN_TEST_VAULT);
  }

  return { vaults, enable };
}

const repoRoot = process.cwd();
const manifestPath = path.join(repoRoot, "manifest.json");
const mainJsPath = path.join(repoRoot, "main.js");
const stylesPath = path.join(repoRoot, "styles.css");

if (!existsSync(mainJsPath)) {
  console.error("Missing main.js. Run `npm run build` first.");
  process.exit(1);
}

const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
const pluginId = manifest.id;
const { vaults, enable } = parseArgs(process.argv.slice(2));

if (vaults.length === 0) {
  console.error("Usage: node scripts/deploy-local.mjs --vault <path-to-vault> [--enable]");
  console.error("Or set the OBSIDIAN_TEST_VAULT environment variable.");
  process.exit(1);
}

for (const vaultPath of vaults) {
  const resolvedVault = path.resolve(vaultPath);
  const obsidianDir = path.join(resolvedVault, ".obsidian");
  if (!existsSync(obsidianDir)) {
    console.error(`Not a valid Obsidian vault (missing .obsidian directory): ${resolvedVault}`);
    process.exit(1);
  }

  const targetDir = path.join(obsidianDir, "plugins", pluginId);
  mkdirSync(targetDir, { recursive: true });

  copyFileSync(manifestPath, path.join(targetDir, "manifest.json"));
  copyFileSync(mainJsPath, path.join(targetDir, "main.js"));
  if (existsSync(stylesPath)) {
    copyFileSync(stylesPath, path.join(targetDir, "styles.css"));
  }

  if (enable) {
    const communityFile = path.join(obsidianDir, "community-plugins.json");
    let list = [];
    if (existsSync(communityFile)) {
      try {
        const parsed = JSON.parse(readFileSync(communityFile, "utf8"));
        if (Array.isArray(parsed)) list = parsed;
      } catch {
        list = [];
      }
    }
    if (!list.includes(pluginId)) {
      list.push(pluginId);
      writeFileSync(communityFile, JSON.stringify(list, null, 2) + "\n", "utf8");
    }
  }

  console.log(`Deployed ${pluginId}@${manifest.version} -> ${targetDir}`);
}
