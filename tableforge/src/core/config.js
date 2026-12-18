/**
 * Central product and licensing configuration for TableForge.
 */
export const CONFIG = Object.freeze({
  PRODUCT_NAME: 'TableForge',
  VERSION: '1.0.0',
  PRICE_LABEL: '$14.99 one-time',
  MOR_PROVIDER: 'polar', // 'polar' | 'dodo'
  POLAR_ORG_ID: '',
  DODO_PRODUCT_ID: '',
  CHECKOUT_URL: 'https://harmishtervadiya.github.io/tableforge/#pricing',
  SITE_URL: 'https://harmishtervadiya.github.io/tableforge/',
  FIREFOX_STORE_URL: '',
  EDGE_STORE_URL: '',
  OFFLINE_GRACE_MS: 14 * 24 * 60 * 60 * 1000,
});
