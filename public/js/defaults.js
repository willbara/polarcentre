/*
 * Default dashboard layout — a small starter you can change.
 * Widget connections + credentials live server-side in ../widgets.json (copy
 * widgets.example.json to get started), keyed by item id; this file only says
 * what to display.
 *
 * Edits made through the ⋯ menu are saved to data/dashboard.json on the
 * server and override this file. "Reset to defaults" in the menu restores it.
 *
 * Header logo: drop images into icons/ and one is picked at random on each load
 * (click the logo for another). With the folder empty, `icon` is used.
 *
 * Icons:
 *   proxmox.png / .svg / .webp  → homarr-labs dashboard-icons (cached by the server)
 *   si-github                   → Simple Icons (tinted to the category color)
 *   mdi-server                  → Material Design Icons (tinted)
 *   https://…                   → used as-is
 *   builtin:cpu                 → built-in glyph
 *   (empty)                     → the service's own /favicon.ico, then a monogram
 */
export default {
  layoutVersion: 4,
  title: "Homelab",
  icon: "builtin:snowflake",
  motd: [
    "All systems nominal. Probably.",
    "It's not DNS. There's no way it's DNS. It was DNS.",
    "Snapshot before you upgrade.",
    "There is no cloud, only other people's computers.",
    "Works on my homelab.",
    "Stay frosty.",
    "Keep calm and read the logs.",
    "Have you tested a restore lately?",
    "Uptime is a lifestyle.",
    "One more container won't hurt.",
  ],
  settings: {
    logoMode: "random",        // "random" = rotate through icons/ · "/icons/<file>" = always that one · "fixed" = the icon above
    statusCheck: "ping",       // "ping" | "off"
    refreshSec: 5,
    grain: 0.08,              // film grain strength
    animateGrain: true,       // grain flickers like film (drawn at exact device pixels, no shimmer)
    pattern: true,            // satin pattern behind everything
    patternSpeed: 1,          // 0 = still … 4 = fast
    cardHeights: "equal",     // "equal" = cards in a row match heights · "fit" = cards size to content
    style: "gummy",           // "gummy" (new design) | "classic" (the original OLED-black look)
    theme: "auto",            // "auto" (follow the system) | "light" | "dark"
    glow: 1,
    accent: "default",         // "default" | "coffee" | "arctic" | "custom"
    accentColor: "#5ee6a0",   // used when accent is "custom"
    showStrip: true,          // status strip under the title
    clock: "24h",             // "24h" | "12h" | "off"
    showBookmarks: true,
  },
  categories: [
    {
      id: "system", name: "System", icon: "cpu", color: "cyan", span: 12, columns: 4,
      items: [
        { id: "cpu",   name: "CPU",       color: "cyan",   widget: { type: "glances", metric: "cpu" } },
        { id: "mem",   name: "Memory",    color: "violet", widget: { type: "glances", metric: "memory" } },
        { id: "disk",  name: "Disk",      color: "amber",  widget: { type: "glances", metric: "fs:/" } },
        { id: "procs", name: "Processes", color: "blue",   widget: { type: "glances", metric: "process" } },
      ],
    },
    {
      id: "services", name: "Services", icon: "server", color: "mint", span: 12, columns: 3,
      items: [
        { id: "homeassistant", name: "Home Assistant", description: "Home automation",
          href: "http://homeassistant.example:8123", icon: "home-assistant.png" },
        { id: "jellyfin", name: "Jellyfin", description: "Media server",
          href: "http://jellyfin.example:8096", icon: "jellyfin.png" },
        { id: "portainer", name: "Portainer", description: "Container management",
          href: "http://portainer.example:9000", icon: "portainer.png" },
      ],
    },
  ],
  bookmarks: [
    { name: "Links", items: [
      { name: "GitHub", abbr: "GH", href: "https://github.com" },
      { name: "Docker Hub", abbr: "DH", href: "https://hub.docker.com" },
      { name: "Proxmox Docs", abbr: "PX", href: "https://pve.proxmox.com/wiki/Main_Page" },
    ] },
  ],
};
