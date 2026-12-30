#!/usr/bin/env node
/**
 * Validate the Home Assistant app (add-on) definitions under addons/.
 *
 * Supervisor parses each app's config.yaml when it builds its store and silently
 * skips any app it cannot read or validate. That is how a single bad key turned
 * into "App AtlasMedia Server has been removed from the repository it was installed
 * from": the app kept running, but it disappeared from the store and stopped
 * getting updates.
 *
 * This mirrors the parts of Supervisor's schema (supervisor/apps/validate.py)
 * that matter in practice:
 *   - a UTF-8 BOM in config.yaml (it is not stripped from text input, so `name`
 *     is read as "\ufeffname" and the app is rejected)
 *   - a key left empty (`services:`) parses as null and fails a list schema
 *   - missing required keys, wrong types, unusable slugs or image names
 *   - options that do not match the declared schema
 *
 * Run with `npm run validate:addon`; CI runs it on every push and pull request.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

// https://github.com/home-assistant/supervisor/blob/main/supervisor/apps/validate.py
const SLUG_RE = /^[-_.A-Za-z0-9]+$/;
const SLUG_MAX_LENGTH = 60;
const VERSION_RE = /^[0-9]+(?:\.[0-9]+)*(?:[-.][0-9A-Za-z]+)*$/;
const VOLUME_RE =
  /^(data|config|ssl|local_apps|addons|backup|share|media|homeassistant_config|all_app_configs|all_addon_configs|app_config|addon_config)(?::(rw|ro))?$/;
const WATCHDOG_RE = /^(?:https?|\[PROTO:\w+\]|tcp):\/\/\[HOST\]:(\[PORT:\d+\]|\d+).*$/;
const WEBUI_RE = /^(?:https?|\[PROTO:\w+\]):\/\/\[HOST\]:\[PORT:\d+\].*$/;
const SCHEMA_ELEMENT_RE =
  /^(?:bool|email|url|port|device(?:\(subsystem=[a-z]+\))?|str(?:\(\d*,\d*\))?|password(?:\(\d*,\d*\))?|int(?:\(-?\d*,-?\d*\))?|float(?:\(-?\d*\.?\d*,-?\d*\.?\d*\))?|match\(.+\)|list\(.+\))\??$/;
const IMAGE_RE = /^([a-zA-Z\-.:\d{}]+\/)*?([-\w{}]+)\/([-\w{}]+)([:.\-\w{}]+)?$/;
const MACHINE_RE = /^!?(intel-nuc|khadas-vim3|generic-aarch64|generic-x86-64|odroid-c2|odroid-c4|odroid-m1|odroid-n2|odroid-xu|qemuarm-64|qemuarm|qemux86-64|qemux86|raspberrypi|raspberrypi2|raspberrypi3-64|raspberrypi3|raspberrypi4-64|raspberrypi4|raspberrypi5-64|yellow|green|tinker)$/;

const ARCH_COMPAT = ["aarch64", "amd64", "armhf", "armv7", "i386"];
const ARCH_DEPRECATED = ["armhf", "armv7", "i386"];

const BOOL_KEYS = [
  "init", "advanced", "ingress", "ingress_stream", "panel_admin", "host_network",
  "host_pid", "host_ipc", "host_uts", "host_dbus", "udev", "tmpfs", "full_access",
  "audio", "video", "gpio", "usb", "uart", "devicetree", "kernel_modules",
  "realtime", "hassio_api", "homeassistant_api", "supervisor_api_tcp",
  "homeassistant_api_proxy", "stdin", "legacy", "docker_api", "auth_api", "journald",
  "apparmor",
];
const LIST_KEYS = [
  "services", "discovery", "backup_exclude", "devices", "privileged", "machine",
  "breaking_versions",
];
const STRING_KEYS = [
  "url", "startup", "boot", "image", "watchdog", "webui", "log_format",
  "hassio_role", "stage", "ingress_entry", "panel_icon", "panel_title",
  "backup_pre", "backup_post", "backup", "homeassistant",
];
const REQUIRED = ["name", "version", "slug", "description", "arch"];

const problems = [];
let checked = 0;

function fail(file, message) {
  problems.push(`${file}: ${message}`);
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Read YAML, rejecting a BOM the way Supervisor's parser would choke on it. */
function readConfig(file, label) {
  const raw = readFileSync(file, "latin1");
  if (raw.startsWith("\xEF\xBB\xBF")) {
    fail(label, "starts with a UTF-8 BOM; Supervisor reads it as part of the first key (save the file as UTF-8 without BOM)");
    return null;
  }
  let data;
  try {
    data = parseYaml(readFileSync(file, "utf8"));
  } catch (err) {
    fail(label, `is not valid YAML: ${err.message}`);
    return null;
  }
  if (!isPlainObject(data)) {
    fail(label, "must be a YAML mapping of keys to values");
    return null;
  }
  return data;
}

/** An empty key (`services:`) parses as null and fails Supervisor's schema. */
function reportEmptyKeys(label, data) {
  const empties = new Set();
  for (const [key, value] of Object.entries(data)) {
    if (value !== null) continue;
    empties.add(key);
    const hint = LIST_KEYS.includes(key)
      ? `use \`${key}: []\` or remove the key`
      : `give it a value or remove the key`;
    fail(label, `\`${key}\` has no value (parsed as null); ${hint}`);
  }
  return empties;
}

function validateSchemaBlock(label, schema) {
  if (schema === false) return;
  if (!isPlainObject(schema)) {
    fail(label, "schema: must be a mapping of option name to element, or false");
    return;
  }
  for (const [key, element] of Object.entries(schema)) {
    if (typeof element !== "string" || !SCHEMA_ELEMENT_RE.test(element)) {
      fail(label, `schema.${key}: ${JSON.stringify(element)} is not a valid schema element (e.g. str, str?, bool, int(1,10), list(str), password, port)`);
    }
  }
}

function validateAddon(dir, { localSlug = true } = {}) {
  const label = relative(REPO_ROOT, join(dir, "config.yaml")).split("\\").join("/");
  const before = problems.length;
  const data = readConfig(join(dir, "config.yaml"), label);
  checked += 1;
  if (!data) return null;

  const emptyKeys = reportEmptyKeys(label, data);

  for (const key of REQUIRED) {
    if (!(key in data)) fail(label, `missing required key \`${key}\``);
  }

  if (typeof data.name === "string" && !data.name.trim()) {
    fail(label, "name: must not be empty");
  }
  if (data.version !== undefined && (typeof data.version !== "string" || !VERSION_RE.test(data.version))) {
    fail(label, `version: ${JSON.stringify(data.version)} must be a quoted tag like "1.2.3"`);
  }
  if (data.slug !== undefined) {
    if (typeof data.slug !== "string" || !SLUG_RE.test(data.slug)) {
      fail(label, `slug: ${JSON.stringify(data.slug)} may only contain letters, digits, dash, underscore and dot`);
    } else if (localSlug && `local_${data.slug}`.length > SLUG_MAX_LENGTH) {
      fail(label, `slug: "local_${data.slug}" is longer than ${SLUG_MAX_LENGTH} characters`);
    }
    if (!data.image && typeof data.slug === "string" && !IMAGE_RE.test(`local/addon-${data.slug}`.toLowerCase())) {
      fail(label, `slug: "${data.slug}" cannot be used as an image name for a locally built app`);
    }
  }
  if (typeof data.description === "string" && !data.description.trim()) {
    fail(label, "description: must not be empty");
  }
  if (data.arch !== undefined) {
    if (!Array.isArray(data.arch) || data.arch.length === 0) {
      fail(label, "arch: must be a non-empty list");
    } else {
      for (const arch of data.arch) {
        if (!ARCH_COMPAT.includes(arch)) {
          fail(label, `arch: ${JSON.stringify(arch)} is not one of ${ARCH_COMPAT.join(", ")}`);
        } else if (ARCH_DEPRECATED.includes(arch)) {
          console.warn(`! ${label}: arch ${arch} is deprecated by Supervisor`);
        }
      }
    }
  }

  for (const key of BOOL_KEYS) {
    if (key in data && !emptyKeys.has(key) && typeof data[key] !== "boolean") {
      fail(label, `${key}: must be true or false, got ${JSON.stringify(data[key])}`);
    }
  }
  for (const key of LIST_KEYS) {
    if (key in data && !emptyKeys.has(key) && !Array.isArray(data[key])) {
      fail(label, `${key}: must be a list, got ${JSON.stringify(data[key])}`);
    }
  }
  for (const key of STRING_KEYS) {
    if (key in data && !emptyKeys.has(key) && typeof data[key] !== "string") {
      fail(label, `${key}: must be a string, got ${JSON.stringify(data[key])}`);
    }
  }
  for (const key of ["startup", "boot", "stage", "log_format", "hassio_role"]) {
    if (key in data && typeof data[key] === "string" && data[key] === "") {
      fail(label, `${key}: must not be empty`);
    }
  }
  if (typeof data.url === "string" && !/^https?:\/\/\S+$/.test(data.url)) {
    fail(label, `url: ${JSON.stringify(data.url)} must be an http(s) URL`);
  }
  if (typeof data.watchdog === "string" && !WATCHDOG_RE.test(data.watchdog)) {
    fail(label, `watchdog: ${JSON.stringify(data.watchdog)} must look like http://[HOST]:[PORT:8000]/path`);
  }
  if (typeof data.webui === "string" && !WEBUI_RE.test(data.webui)) {
    fail(label, `webui: ${JSON.stringify(data.webui)} must look like http://[HOST]:[PORT:8000]`);
  }
  if ("ingress_port" in data) {
    const port = data.ingress_port;
    if (!Number.isInteger(port) || (port !== 0 && (port < 1 || port > 65535))) {
      fail(label, `ingress_port: ${JSON.stringify(port)} must be a port number, or 0 for a dynamic port`);
    }
  }
  if ("timeout" in data) {
    const timeout = data.timeout;
    if (!Number.isInteger(timeout) || timeout < 10 || timeout > 300) {
      fail(label, "timeout: must be an integer between 10 and 300 seconds");
    }
  }
  if ("ports" in data) {
    if (!isPlainObject(data.ports)) {
      fail(label, "ports: must be a mapping of container port to host port");
    } else {
      for (const [container, host] of Object.entries(data.ports)) {
        if (!/^\d+\/(tcp|udp)$/.test(container)) {
          fail(label, `ports: key ${JSON.stringify(container)} must look like "8080/tcp"`);
        }
        if (host !== null && (!Number.isInteger(host) || host < 1 || host > 65535)) {
          fail(label, `ports.${container}: ${JSON.stringify(host)} must be a port number, or null to disable`);
        }
      }
    }
  }
  if ("ports_description" in data && !isPlainObject(data.ports_description)) {
    fail(label, "ports_description: must be a mapping of container port to description");
  }
  if ("machine" in data && Array.isArray(data.machine)) {
    for (const machine of data.machine) {
      if (typeof machine !== "string" || !MACHINE_RE.test(machine)) {
        fail(label, `machine: ${JSON.stringify(machine)} is not a known machine type`);
      }
    }
  }

  if ("map" in data) {
    if (!Array.isArray(data.map)) {
      fail(label, "map: must be a list of volumes");
    } else {
      data.map.forEach((entry, index) => {
        if (typeof entry === "string") {
          if (!VOLUME_RE.test(entry)) fail(label, `map[${index}]: "${entry}" is not a known volume`);
          return;
        }
        if (!isPlainObject(entry)) {
          fail(label, `map[${index}]: must be a volume name or an object with a \`type\``);
          return;
        }
        if (typeof entry.type !== "string" || !VOLUME_RE.test(entry.type)) {
          fail(label, `map[${index}].type: ${JSON.stringify(entry.type)} is not a known volume`);
        }
        if ("read_only" in entry && typeof entry.read_only !== "boolean") {
          fail(label, `map[${index}].read_only: must be true or false`);
        }
        if ("path" in entry && typeof entry.path !== "string") {
          fail(label, `map[${index}].path: must be a string`);
        }
      });
      if (data.map.some((entry) => (typeof entry === "string" ? entry : entry?.type) === "config")) {
        if (data.map.some((entry) => ["app_config", "addon_config", "homeassistant_config"].includes(typeof entry === "string" ? entry : entry?.type))) {
          console.warn(`! ${label}: map mixes \`config\` with an app-config volume; Supervisor ignores it`);
        }
      }
    }
  }

  const hasOptions = "options" in data;
  const hasSchema = "schema" in data;
  if (hasOptions && !isPlainObject(data.options)) {
    fail(label, "options: must be a mapping");
  }
  if (hasSchema) validateSchemaBlock(label, data.schema);
  if (hasOptions && isPlainObject(data.options) && isPlainObject(data.schema)) {
    for (const key of Object.keys(data.options)) {
      if (!(key in data.schema)) {
        fail(label, `options.${key}: has no entry in schema, so Supervisor rejects the app`);
      }
    }
    for (const [key, element] of Object.entries(data.schema)) {
      const optional = typeof element === "string" && element.endsWith("?");
      if (!optional && !(key in data.options)) {
        fail(label, `schema.${key}: required option is missing from options, so Supervisor rejects the app`);
      }
      if (optional && !(key in data.options)) {
        console.warn(`! ${label}: optional option \`${key}\` is not listed in options; it will not be preset`);
      }
    }
  }

  if (problems.length === before) {
    console.log(`✓ ${label} — ${data.name ?? "?"} ${data.version ?? "?"} (slug local_${data.slug ?? "?"})`);
  }
  return data;
}

/** A BOM anywhere in an app's sources breaks a YAML reader or a Dockerfile parser. */
function checkBoms(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "node_modules" && entry.name !== ".git") checkBoms(path);
      continue;
    }
    const head = readFileSync(path).subarray(0, 3);
    if (head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf) {
      const label = relative(REPO_ROOT, path).split("\\").join("/");
      if (!label.endsWith("config.yaml")) {
        fail(label, "starts with a UTF-8 BOM; save it as UTF-8 without BOM");
      }
    }
  }
}

function findAddonDirs(base) {  return readdirSync(base)
    .map((entry) => join(base, entry))
    .filter((path) => statSync(path).isDirectory())
    .filter((path) => {
      try {
        return statSync(join(path, "config.yaml")).isFile();
      } catch {
        return false;
      }
    });
}

const addonsDir = join(REPO_ROOT, "addons");
const dirs = findAddonDirs(addonsDir);
if (dirs.length === 0) fail("addons/", "no app found (expected <app>/config.yaml)");

/** Supervisor drops a translation file it cannot parse, and the option names and descriptions disappear with it. */
function checkTranslations(dir) {
  let files = [];
  try {
    files = readdirSync(join(dir, "translations")).filter((name) => /\.(ya?ml|json)$/.test(name));
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
  }
  for (const name of files) {
    const path = join(dir, "translations", name);
    const label = relative(REPO_ROOT, path).split("\\").join("/");
    let data;
    try {
      data = parseYaml(readFileSync(path, "utf8"));
    } catch (err) {
      fail(label, `invalid YAML: ${err.message.split("\n")[0]}`);
      continue;
    }
    for (const [key, entry] of Object.entries(data?.configuration ?? {})) {
      if (typeof entry?.name !== "string") fail(label, `configuration.${key}.name: must be a string`);
      if (entry?.description != null && typeof entry.description !== "string") {
        fail(label, `configuration.${key}.description: must be a string`);
      }
    }
  }
}

const slugs = new Map();
for (const dir of dirs) {
  checkBoms(dir);
  checkTranslations(dir);
  const data = validateAddon(dir);
  if (data?.slug) {
    if (slugs.has(data.slug)) {
      fail(relative(REPO_ROOT, dir).split("\\").join("/"), `slug "${data.slug}" is already used by ${slugs.get(data.slug)}`);
    } else {
      slugs.set(data.slug, relative(REPO_ROOT, dir).split("\\").join("/"));
    }
  }
}

// The repository definition Supervisor needs to offer this repo in the store.
try {
  const repository = readConfig(join(REPO_ROOT, "repository.yaml"), "repository.yaml");
  reportEmptyKeys("repository.yaml", repository ?? {});
  if (repository && typeof repository.name !== "string") {
    fail("repository.yaml", "missing required key `name`");
  }
  if (repository && typeof repository.url === "string" && !/^https?:\/\/\S+$/.test(repository.url)) {
    fail("repository.yaml", `url: ${JSON.stringify(repository.url)} must be an http(s) URL`);
  }
} catch (err) {
  if (err.code === "ENOENT") {
    console.warn("! repository.yaml is missing; this repo cannot be added as an app repository");
  } else {
    throw err;
  }
}

if (problems.length > 0) {
  console.error(`\n${problems.length} problem(s) in ${checked} app config(s):\n`);
  for (const problem of problems) console.error(`✗ ${problem}`);
  console.error("\nSupervisor skips an app it cannot validate: it disappears from the app store and stops getting updates.");
  process.exit(1);
}

console.log(`\n${checked} app config(s) valid.`);
