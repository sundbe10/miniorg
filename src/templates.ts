export const SHIP_TEMPLATES = ['node-cli', 'node-api'] as const;

export type ShipTemplate = (typeof SHIP_TEMPLATES)[number];

export const SHIP_TEMPLATE_ALLOWED_VALUES = SHIP_TEMPLATES.join('|');
export const SHIP_TEMPLATE_VALIDATION_ERROR = `Invalid template value. Allowed values: ${SHIP_TEMPLATE_ALLOWED_VALUES}`;

export function isShipTemplate(value: string): value is ShipTemplate {
  return SHIP_TEMPLATES.includes(value as ShipTemplate);
}
