export type NodeKind = "a" | "au" | "e";
export type EdgeKind = "quote" | "author" | "entity" | "cooccur";

export type RawGraphNode = {
  id: string;
  k: NodeKind;
  t: string;
  /** Topic key for articles (e.g. "ai", "design") */
  s?: string;
  /** Mention count for entities */
  n?: number;
};

export type RawGraphEdge = {
  s: string;
  t: string;
  k: EdgeKind;
  /** Weight for co-occurrence edges */
  w?: number;
};

export type GraphPayload = {
  ok?: boolean;
  engine?: "neo4j" | "postgres";
  nodes: RawGraphNode[];
  edges: RawGraphEdge[];
  progress: { extracted: number; total: number };
};

export type GraphMode = "concepts" | "galaxy" | "network";
export type GraphTheme = "dark" | "light";

export interface PositionedNode extends RawGraphNode {
  x: number;
  y: number;
  z: number;
  vx?: number;
  vy?: number;
  vz?: number;
  fx?: number;
  fy?: number;
  fz?: number;
  radius: number;
  deg: number;
  /** Computed community index when Louvain is active */
  community?: number;
}

export interface PositionedLink {
  source: PositionedNode;
  target: PositionedNode;
  kind: EdgeKind;
  weight: number;
  backbone?: boolean;
}

export interface GraphFilterState {
  topics: string[];
  kinds: Record<NodeKind, boolean>;
  edgeKinds: Record<EdgeKind, boolean>;
  minDegree: number;
  communityMode: boolean;
}

export const DEFAULT_FILTERS: GraphFilterState = {
  topics: [],
  kinds: { a: true, au: false, e: true },
  edgeKinds: { quote: true, author: false, entity: true, cooccur: true },
  minDegree: 0,
  communityMode: false,
};

export type RelatedEntity = {
  name: string;
  label: string;
  w: number;
  count: number;
};

export type ShortestPathResult = {
  length: number | null;
  nodes: { k: NodeKind; id: string; t: string }[];
  rels: string[];
  source: "neo4j" | "local";
};

export type PathTree = {
  nodes: PositionedNode[];
  links: PositionedLink[];
  levels: Map<string, number>;
  rootId: string;
  hops: { from: RawGraphNode; to: RawGraphNode; rel: string }[];
  unreachable?: boolean;
};
