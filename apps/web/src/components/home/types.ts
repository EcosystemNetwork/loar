/** A universe as the home page shows it. */
export interface EnrichedUniverse {
  id: string;
  name: string;
  description: string;
  imageURL?: string;
  portraitImageURL?: string;
  creator?: string;
  /** Published (canon) episodes. */
  nodeCount: number;
  createdAt: number;
}
