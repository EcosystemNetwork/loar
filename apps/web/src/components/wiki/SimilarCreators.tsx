/** Foot of a creator's article: others a brand might book instead, plus the shortlist tray. */
import { ArticleSection } from './EntityArticle';
import { similarCreators } from './roster';
import { ShortlistTray } from './Shortlist';
import { RosterCard } from './TalentRoster';
import { useRoster } from './useRoster';

export function SimilarCreators({
  entityId,
  universeAddress,
}: {
  entityId: string;
  universeAddress: string;
}) {
  const { entries } = useRoster(universeAddress);
  const similar = similarCreators(entries, entityId, 4);
  return (
    <>
      {similar.length > 0 && (
        <ArticleSection id="similar-creators" title="Similar creators">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {similar.map((e) => (
              <RosterCard key={e.entity.id} entry={e} universeAddress={universeAddress} />
            ))}
          </div>
        </ArticleSection>
      )}
      <ShortlistTray universeAddress={universeAddress} entries={entries} />
    </>
  );
}
