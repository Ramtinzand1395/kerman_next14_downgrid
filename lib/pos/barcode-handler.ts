import { z } from "zod";
import { posAuthResponse, type PosAuthResult } from "./auth-core.ts";
import type { assignPosBarcode } from "./barcode-assignment.ts";
import { BarcodeError } from "./barcode-registry.ts";

const objectId = z.string().regex(/^[0-9a-f]{24}$/i).transform((id) => id.toLowerCase());
const assignmentInput = z.object({
  productId: objectId,
  variantId: objectId.optional(),
  idempotencyKey: z.string().trim().min(1).max(128),
}).strict();

function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

export async function handleBarcodeAssignment(request: Request, dependencies: {
  authenticate: (request: Request) => Promise<PosAuthResult>;
  assign: typeof assignPosBarcode;
}) {
  try {
    const authentication = await dependencies.authenticate(request);
    if (!authentication.ok) return posAuthResponse(authentication);

    const body = assignmentInput.safeParse(await request.json().catch(() => undefined));
    if (!body.success) return json({ error: { code: "POS_BARCODE_INVALID_INPUT" } }, 400);

    return json(await dependencies.assign({ ...body.data, deviceId: authentication.device.deviceId }));
  } catch (error) {
    if (error instanceof BarcodeError) return json({ error: { code: error.code } }, error.status);
    console.error("[pos.catalog.barcodes.assign] assignment failed");
    return json({ error: { code: "POS_BARCODE_UNAVAILABLE" } }, 500);
  }
}
