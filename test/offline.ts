import { vi } from "vitest";

// Tests exercise production origins. Only explicitly mocked outbound requests may succeed.
vi.stubGlobal("fetch", async () => { throw new Error("Unexpected outbound test request"); });
