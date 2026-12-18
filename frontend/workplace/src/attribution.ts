import config from '../../../src/jevmarket/attribution_config.json';
export { config };
export const term = (key: keyof typeof config.glossary, zh: boolean) =>
  config.glossary[key][zh ? 'zh' : 'en'];
export const label = (key: keyof typeof config.labels, zh: boolean) =>
  config.labels[key][zh ? 'zh' : 'en'];
export function sourceLabel(
  source: {
    publisher: string | null;
    aggregator?: string | null;
    original_publisher?: string | null;
    source_verified?: boolean;
  },
  zh: boolean,
) {
  const aggregator = source.aggregator || null;
  const original =
    source.source_verified && source.original_publisher
      ? source.original_publisher
      : term('unverified_source', zh);
  return (
    (aggregator ? 'via ' + aggregator + ' · ' : '') + term('original_source', zh) + ': ' + original
  );
}
