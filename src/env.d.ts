import type { ImportEngineerAgent } from "./agent/ImportEngineerAgent";

declare global {
  interface Env {
    OPS_EVAL_INGEST_TOKEN?: string;
    ImportEngineer: DurableObjectNamespace<ImportEngineerAgent>;
    ASSETS?: Fetcher;
  }
}
