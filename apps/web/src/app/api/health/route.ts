import { NextResponse } from "next/server";
import { serviceTx } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await serviceTx((tx) => tx`select 1`);
    return NextResponse.json({ ok: true, schema: "outbound_engine" });
  } catch {
    return NextResponse.json({ ok: false }, { status: 503 });
  }
}
