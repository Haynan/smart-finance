import { z } from 'zod';
import { accountSchema, categorySchema, manualEntrySchema } from './manual-entry';
import { purchaseFields } from './purchase-fields';

const selection = z
  .string()
  .transform((value) => value || null)
  .pipe(z.uuid().nullable());
export const accountFields = accountSchema.safeExtend({
  ownerId: selection,
  reason: purchaseFields.shape.reason,
});
export const categoryFields = categorySchema.extend({ reason: purchaseFields.shape.reason });
export const manualFields = manualEntrySchema.extend({
  date: purchaseFields.shape.dueDate,
  cents: purchaseFields.shape.total,
  payerId: selection,
  operatorId: selection,
  categoryId: selection,
  obligationId: selection,
  reason: purchaseFields.shape.reason,
});
