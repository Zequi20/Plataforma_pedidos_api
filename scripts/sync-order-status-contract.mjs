import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const apiRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const contractPath = join(apiRoot, 'packages/shared/src/order-status-contract.json');
const contract = JSON.parse(readFileSync(contractPath, 'utf8'));
const checkOnly = process.argv.includes('--check');

const quote = value => JSON.stringify(value);
const dartQuote = value => `'${String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
const prettyJson = value => JSON.stringify(value, null, 2);

const renderTypeScript = () => {
  const statuses = contract.canonicalStatuses;
  const statusUnion = statuses.map(quote).join(' | ');
  return `// GENERATED FILE. Source: Y4pido-api/packages/shared/src/order-status-contract.json
export const ORDER_STATUS_CONTRACT_VERSION = ${contract.schemaVersion} as const;
export const ORDER_STATUS_VALUES = ${prettyJson(statuses)} as const;
export type CanonicalOrderStatus = ${statusUnion};
export type OrderFulfillmentType = "DELIVERY" | "PICKUP";
/** SERVICE orders are PICKUP; the profile only changes how they are presented. */
export type OrderStatusProfile = OrderFulfillmentType | "SERVICE";

export const ORDER_STATUS_ALIASES: Readonly<Record<string, CanonicalOrderStatus>> = ${prettyJson(contract.aliases)};
export const ORDER_STATUS_WORKFLOWS = ${prettyJson(contract.workflows)} as const;
export const ORDER_STATUS_TERMINAL_VALUES = ${prettyJson(contract.terminalStatuses)} as const;
export const ORDER_STATUS_COURIER_TRACKING_VALUES = ${prettyJson(contract.courierTrackingStatuses)} as const;
export const ORDER_STATUS_VISUAL_TIMELINES = ${prettyJson(contract.visualTimelines)} as const;
export const ORDER_STATUS_LABELS = ${prettyJson(contract.labels)} as const;

const canonicalStatuses = new Set<string>(ORDER_STATUS_VALUES);

export function normalizeCanonicalOrderStatus(value: unknown): CanonicalOrderStatus | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value.trim().toUpperCase().replace(/[\\s-]+/g, "_");
  if (canonicalStatuses.has(normalized)) return normalized as CanonicalOrderStatus;
  return ORDER_STATUS_ALIASES[normalized];
}

export function orderStatusContractLabel(
  status: unknown,
  audience: "customer" | "merchant" | "courier" = "merchant",
  profile: OrderStatusProfile = "DELIVERY",
): string {
  const canonical = normalizeCanonicalOrderStatus(status) ?? "PLACED";
  return ORDER_STATUS_LABELS[audience][profile][canonical];
}
`;
};

const renderDart = (kind) => {
  const prefix = kind === 'customer' ? 'customer' : 'courier';
  const visual = contract.visualTimelines[kind];
  const aliases = Object.entries(contract.aliases)
    .map(([key, value]) => `  ${dartQuote(key)}: ${dartQuote(value)},`)
    .join('\n');
  const values = contract.canonicalStatuses.map(value => `  ${dartQuote(value)},`).join('\n');
  const workflows = Object.entries(contract.workflows)
    .map(([key, value]) => `  ${dartQuote(key)}: <String>[${value.map(dartQuote).join(', ')}],`)
    .join('\n');
  const timelines = Object.entries(visual)
    .map(([key, value]) => `  ${dartQuote(key)}: <String>[${value.map(dartQuote).join(', ')}],`)
    .join('\n');
  const labels = Object.entries(contract.labels)
    .map(([audience, fulfillmentLabels]) => {
      const fulfillment = Object.entries(fulfillmentLabels)
        .map(([fulfillmentType, statusLabels]) => {
          const statuses = Object.entries(statusLabels)
            .map(([status, label]) => `        ${dartQuote(status)}: ${dartQuote(label)},`)
            .join('\n');
          return `      ${dartQuote(fulfillmentType)}: <String, String>{\n${statuses}\n      },`;
        })
        .join('\n');
      return `  ${dartQuote(audience)}: <String, Map<String, String>>{\n${fulfillment}\n  },`;
    })
    .join('\n');
  const terminal = contract.terminalStatuses.map(dartQuote).join(', ');
  const tracking = contract.courierTrackingStatuses.map(dartQuote).join(', ');

  return `// GENERATED FILE. Source: Y4pido-api/packages/shared/src/order-status-contract.json
const int orderStatusContractVersion = ${contract.schemaVersion};
const List<String> orderStatusValues = <String>[
${values}
];
const Map<String, String> orderStatusAliases = <String, String>{
${aliases}
};
const Map<String, List<String>> orderStatusWorkflows = <String, List<String>>{
${workflows}
};
const Map<String, List<String>> orderStatusVisualTimelines = <String, List<String>>{
${timelines}
};
const Map<String, Map<String, Map<String, String>>> orderStatusLabels =
    <String, Map<String, Map<String, String>>>{
${labels}
};
const Set<String> orderStatusTerminalValues = <String>{${terminal}};
const Set<String> orderStatusCourierTrackingValues = <String>{${tracking}};

String? normalizeCanonicalOrderStatus(String? rawValue) {
  final raw = rawValue?.trim();
  if (raw == null || raw.isEmpty) return null;
  final normalized = raw.toUpperCase().replaceAll(RegExp(r'[\\s-]+'), '_');
  if (orderStatusValues.contains(normalized)) return normalized;
  return orderStatusAliases[normalized];
}

List<String> orderStatusVisualTimeline({required String fulfillmentType}) {
  final timeline = orderStatusVisualTimelines[fulfillmentType.toUpperCase()];
  return timeline ?? orderStatusVisualTimelines['DELIVERY']!;
}

String orderStatusContractLabel({
  required String status,
  required String audience,
  String fulfillmentType = 'DELIVERY',
}) {
  final canonical = normalizeCanonicalOrderStatus(status) ?? 'PLACED';
  return orderStatusLabels[audience]?[fulfillmentType.toUpperCase()]?[canonical] ??
      orderStatusLabels['customer']!['DELIVERY']!['PLACED']!;
}

// Keep a stable prefix so generated files are easy to identify in diffs.
const String orderStatusContractGeneratedFor = '${prefix}_app';
`;
};

const outputs = [
  [
    join(apiRoot, '../y4pido_comercio/app/lib/generated/order-status-contract.ts'),
    renderTypeScript(),
  ],
  [
    join(apiRoot, '../y4pido_app/lib/features/orders/domain/entities/order_status_contract.dart'),
    renderDart('customer'),
  ],
  [
    join(apiRoot, '../y4pido_repartidor/lib/features/deliveries/domain/entities/order_status_contract.dart'),
    renderDart('courier'),
  ],
];

let failed = false;
for (const [outputPath, content] of outputs) {
  let current = '';
  try {
    current = readFileSync(outputPath, 'utf8');
  } catch {
    // Missing generated files are handled below.
  }

  if (current !== content) {
    failed = true;
    if (!checkOnly) {
      mkdirSync(dirname(outputPath), { recursive: true });
      writeFileSync(outputPath, content);
      process.stdout.write(`updated ${outputPath}\n`);
    } else {
      process.stdout.write(`out-of-date ${outputPath}\n`);
    }
  }
}

if (checkOnly && failed) process.exitCode = 1;
