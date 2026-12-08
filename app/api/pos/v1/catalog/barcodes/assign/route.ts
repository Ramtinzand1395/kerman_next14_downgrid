import { authenticatePosRequest } from "@/lib/pos/auth";
import { assignPosBarcode } from "@/lib/pos/barcode-assignment";
import { handleBarcodeAssignment } from "@/lib/pos/barcode-handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function POST(request: Request) {
  return handleBarcodeAssignment(request, {
    authenticate: (incomingRequest) => authenticatePosRequest(incomingRequest, ["barcodes:write"]),
    assign: assignPosBarcode,
  });
}
