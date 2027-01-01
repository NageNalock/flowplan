// SQLite semantic search scans vectors in JS (lib/ai/semantic.ts); pgvector is unused.
export const vectorStoreActive = () => false;
export const VECTOR_TABLE = "ai_embedding_vectors";
export const VECTOR_TRIGGER = "ai_embeddings_vector_sync";
export const VECTOR_FUNCTIONS: string[] = [];

export async function ensureVectorStore(): Promise<boolean> {
  return false;
}
export async function ensureVectorIndex(_dims: number) {}
export function syncVectors(): Promise<void> {
  return Promise.resolve();
}
export async function vectorsStored(_dims: number) {}
export async function vectorStoreStatus() {
  return { active: false as const, complete: false, indexed: [] as number[] };
}

export type VectorHit = { pageId: string; rowId: string; chunk: number; score: number };
export async function nearestVectors(
  _workspaceId: string,
  _model: string,
  _query: Float32Array,
  _limit: number,
  _filter: { pages?: Set<string> | null; exclude?: { pageId: string; rowId: string } } = {},
): Promise<VectorHit[] | null> {
  return null;
}
