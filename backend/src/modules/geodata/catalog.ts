// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 HakunaMaruna
export type CatalogEntry = { type: 'geosite' | 'geoip'; code: string; name: string; description: string; source?: string };

// Кураторированный каталог категорий для быстрого построения правил роутинга.
// Это справочник, а не геодата-файлы: Xray подтягивает актуальные списки сам.
export const GEODATA_CATALOG: CatalogEntry[] = [
  // ── geosite ──────────────────────────────────────────────────────────────
  { type: 'geosite', code: 'google', name: 'Google', description: 'Search, Gmail, Drive, YouTube and other Google services' },
  { type: 'geosite', code: 'youtube', name: 'YouTube', description: 'Video hosting and CDN' },
  { type: 'geosite', code: 'telegram', name: 'Telegram', description: 'Messenger and its CDN' },
  { type: 'geosite', code: 'whatsapp', name: 'WhatsApp', description: 'Messenger' },
  { type: 'geosite', code: 'signal', name: 'Signal', description: 'Private messenger' },
  { type: 'geosite', code: 'discord', name: 'Discord', description: 'Chat and voice platform' },
  { type: 'geosite', code: 'twitter', name: 'X / Twitter', description: 'Social network' },
  { type: 'geosite', code: 'facebook', name: 'Facebook', description: 'Social network and Instagram' },
  { type: 'geosite', code: 'instagram', name: 'Instagram', description: 'Photo and video social network' },
  { type: 'geosite', code: 'tiktok', name: 'TikTok', description: 'Short video platform' },
  { type: 'geosite', code: 'netflix', name: 'Netflix', description: 'Streaming video' },
  { type: 'geosite', code: 'spotify', name: 'Spotify', description: 'Streaming music' },
  { type: 'geosite', code: 'apple', name: 'Apple', description: 'App Store, iCloud and Apple services' },
  { type: 'geosite', code: 'microsoft', name: 'Microsoft', description: 'Windows Update, Office and Azure' },
  { type: 'geosite', code: 'github', name: 'GitHub', description: 'Code hosting and raw content' },
  { type: 'geosite', code: 'gitlab', name: 'GitLab', description: 'Code hosting' },
  { type: 'geosite', code: 'cloudflare', name: 'Cloudflare', description: 'CDN and security provider' },
  { type: 'geosite', code: 'amazon', name: 'Amazon', description: 'AWS and retail domains' },
  { type: 'geosite', code: 'openai', name: 'OpenAI', description: 'ChatGPT and API endpoints' },
  { type: 'geosite', code: 'anthropic', name: 'Anthropic', description: 'Claude and API endpoints' },
  { type: 'geosite', code: 'deepseek', name: 'DeepSeek', description: 'AI assistant' },
  { type: 'geosite', code: 'porn', name: 'Adult content', description: 'Adult content blocklist category' },
  { type: 'geosite', code: 'gambling', name: 'Gambling', description: 'Gambling and betting sites' },
  { type: 'geosite', code: 'social', name: 'Social networks', description: 'Aggregated social media category' },
  { type: 'geosite', code: 'video', name: 'Video', description: 'Aggregated video streaming category' },
  { type: 'geosite', code: 'games', name: 'Games', description: 'Gaming platforms and stores' },
  { type: 'geosite', code: 'download', name: 'Downloads', description: 'File hosting and download services' },
  { type: 'geosite', code: 'crypto', name: 'Crypto', description: 'Exchanges and blockchain services' },
  { type: 'geosite', code: 'bank', name: 'Banking', description: 'Banks and payment systems' },
  { type: 'geosite', code: 'ru', name: 'Russia (.ru)', description: 'Russian top-level domains' },
  { type: 'geosite', code: 'category-ads-all', name: 'Ads (all)', description: 'Advertising and tracking domains' },
  { type: 'geosite', code: 'private', name: 'Private / internal', description: 'RFC1918 and local domains' },

  // RoscomVPN geo (hydraponique/roscomvpn-geosite, roscomvpn-geoip)
  { type: 'geosite', code: 'category-geoblock-ru', name: 'RoscomVPN blocked (RU)', description: 'Domains blocked in Russia according to the RoscomVPN list', source: 'roscomvpn' },
  { type: 'geosite', code: 'category-ru', name: 'RoscomVPN Russia', description: 'Russian domains and services from the RoscomVPN list', source: 'roscomvpn' },
  { type: 'geosite', code: 'steam', name: 'Steam', description: 'Steam store, community and CDN', source: 'roscomvpn' },

  // ── geoip ────────────────────────────────────────────────────────────────
  { type: 'geoip', code: 'ru', name: 'Russia', description: 'Russian IP ranges' },
  { type: 'geoip', code: 'us', name: 'United States', description: 'US IP ranges' },
  { type: 'geoip', code: 'cn', name: 'China', description: 'Chinese IP ranges' },
  { type: 'geoip', code: 'de', name: 'Germany', description: 'German IP ranges' },
  { type: 'geoip', code: 'fr', name: 'France', description: 'French IP ranges' },
  { type: 'geoip', code: 'gb', name: 'United Kingdom', description: 'UK IP ranges' },
  { type: 'geoip', code: 'nl', name: 'Netherlands', description: 'Dutch IP ranges' },
  { type: 'geoip', code: 'jp', name: 'Japan', description: 'Japanese IP ranges' },
  { type: 'geoip', code: 'kr', name: 'South Korea', description: 'Korean IP ranges' },
  { type: 'geoip', code: 'in', name: 'India', description: 'Indian IP ranges' },
  { type: 'geoip', code: 'br', name: 'Brazil', description: 'Brazilian IP ranges' },
  { type: 'geoip', code: 'ua', name: 'Ukraine', description: 'Ukrainian IP ranges' },
  { type: 'geoip', code: 'tr', name: 'Turkey', description: 'Turkish IP ranges' },
  { type: 'geoip', code: 'ir', name: 'Iran', description: 'Iranian IP ranges' },
  { type: 'geoip', code: 'kp', name: 'North Korea', description: 'North Korean IP ranges' },
  { type: 'geoip', code: 'private', name: 'Private networks', description: 'RFC1918, loopback and link-local' },
  { type: 'geoip', code: 'cloudflare', name: 'Cloudflare', description: 'Cloudflare edge networks' },
  { type: 'geoip', code: 'google', name: 'Google', description: 'Google IP ranges' },
  { type: 'geoip', code: 'telegram', name: 'Telegram', description: 'Telegram IP ranges' },
];
