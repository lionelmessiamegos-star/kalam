import { handleAdminUsers } from "../../../../server/api/handlers";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request): Promise<Response> {
  return handleAdminUsers(request);
}
