import { describe, expect, it } from 'vitest';
import {
  OTHER_CATEGORY,
  categoryForNiche,
  filterRoster,
  formatPrice,
  isRoster,
  normalizePlatforms,
  parseDollars,
  quoteBrief,
  similarCreators,
  sortRoster,
  toRosterEntry,
} from './roster';
import type { WikiEntity } from './types';

/** Every niche on the live UGC AI Agency roster. */
const NICHES = [
  'AI tools',
  'ASMR: whispering, tapping, crinkles, relaxing and sleep content, roleplay',
  'Adaptive & disability products',
  'Anime merch & collectibles',
  'Aquariums & exotic pets',
  'BBQ & grilling',
  'Baking',
  'Beach & swim',
  'Board games & tabletop',
  'Books (BookTok)',
  'Boxing & martial arts',
  'Budget backpacking',
  'Camping & RV',
  'Car & auto',
  'Careers & job hunting',
  'Caregiving',
  'Cat products',
  'Coffee & espresso',
  'College & student life',
  'Construction & workwear',
  'Cosplay',
  'Cruises',
  'Crypto & fintech',
  'Cybersecurity & VPNs',
  'Cycling',
  'Dental & oral care',
  'Drones',
  'E-bikes & micromobility',
  'Eco & sustainable products',
  'Education & homeschool apps',
  'Equestrian',
  'Eyewear',
  'Faith & family',
  'Farm & ranch',
  'Fashion, thrift & accessories',
  'Fishing',
  'Fitness & supplements',
  'Food, cooking & kitchenware',
  'Fragrance',
  'Freelancing & side hustles',
  'Gaming, peripherals & energy drinks',
  'Gardening & houseplants',
  'Golf',
  'Haircare',
  'Hiking',
  'Home improvement & DIY tools',
  'Home, cleaning & organization',
  'Insurance',
  'Jewelry',
  'K-beauty',
  "Kids' toys",
  'LGBTQ+ lifestyle brands',
  'Language learning',
  'Luxury travel & hotels',
  'Makeup for mature skin',
  'Maternity',
  'Meal kits',
  'Meditation & mental health apps',
  "Men's fashion & suiting",
  "Men's grooming",
  'Menopause',
  'Military & veteran life',
  'Mobile gaming',
  'Mobility & senior living',
  'Modest fashion',
  'Music gear & instruments',
  'Nail art',
  'Nurses & medical scrubs',
  'Outdoor family adventures',
  'PC building',
  'Parenting & family products',
  'Personal finance & money apps',
  'Pets & outdoor gear',
  'Phone accessories',
  'Photography & cameras',
  'Plus-size fashion',
  'Real estate & home buying',
  'Running',
  'Senior tech help',
  'Skateboarding',
  'Skincare & beauty',
  'Sleep & mattresses',
  'Smart home',
  'Snow sports',
  'Streetwear & sneakers',
  'Surfing',
  'Tattoo aftercare',
  'Teachers & classroom supplies',
  'Tech gadgets & productivity apps',
  'Teen & back-to-school',
  'Theme parks & family travel',
  'Travel',
  'Truckers & road life',
  'Vegan & plant-based food',
  'Watches',
  'Wedding & bridal',
  'Wellness & supplements for women',
  'Wine & spirits (21+)',
  "Women's health & fertility",
  'Yoga & pilates',
];

const person = (id: string, metadata: Record<string, unknown>): WikiEntity => ({
  id,
  name: id,
  description: '',
  kind: 'person',
  imageUrl: null,
  universeAddress: 'u',
  metadata,
  createdAt: '2026-12-15',
});
const amy = toRosterEntry(
  person('Amy', {
    niche: 'Golf',
    platforms: 'TikTok, YouTube (long-form reviews), Instagram Reels',
    homePlace: 'Austin, TX',
    rateCardEstimate:
      'Static photo set (5 images): $90; 30s UGC video: $165; Unboxing video: $140; Monthly retainer (8 videos): $1200; Paid usage, per month: +30% of fee (estimates, USD)',
  })
);
const bo = toRosterEntry(
  person('Bo', { niche: 'Running', platforms: 'TikTok', rateCardEstimate: '60s review: $250' })
);
const cy = toRosterEntry(person('Cy', { niche: 'Baking', sampleHooks: 'x' }));
const all = [cy, bo, amy];

describe('roster', () => {
  it('gives every live niche a category', () => {
    expect(NICHES.filter((x) => categoryForNiche(x) === OTHER_CATEGORY)).toEqual([]);
  });

  it('puts ambiguous niches where a brand would look', () => {
    expect(categoryForNiche('Personal finance & money apps')).toBe('Money & careers');
    expect(categoryForNiche('Education & homeschool apps')).toBe('Family & learning');
    expect(categoryForNiche('Nurses & medical scrubs')).toBe('Work & community');
    expect(categoryForNiche('E-bikes & micromobility')).toBe('Sport & outdoors');
    expect(categoryForNiche('Careers & job hunting')).toBe('Money & careers');
    expect(categoryForNiche('Anime merch & collectibles')).toBe('Gaming & fandom');
    expect(categoryForNiche('Theme parks & family travel')).toBe('Travel');
  });

  it('collapses platform variants', () => {
    expect(normalizePlatforms('YouTube Shorts, YouTube (long-form), Instagram Reels, X')).toEqual([
      'Instagram',
      'YouTube',
      'X',
    ]);
    expect(normalizePlatforms(undefined)).toEqual([]);
  });

  it('prices from the cheapest single video, not a photo set or retainer', () => {
    expect(amy.from).toBe(140);
    expect(amy.priced).toHaveLength(4);
    expect(cy.from).toBeNull();
    expect(parseDollars('+30% of fee')).toBeNull();
    expect(formatPrice('$1200')).toBe('$1,200');
    expect(formatPrice('+30% of fee')).toBe('+30% of fee');
  });

  it('filters and sorts, keeping unpriced creators last', () => {
    expect(filterRoster(all, { platform: 'YouTube' })).toEqual([amy]);
    expect(filterRoster(all, { max: 200 })).toEqual([amy]);
    expect(filterRoster(all, { q: 'austin golf' })).toEqual([amy]);
    expect(sortRoster(all, 'price-desc')).toEqual([bo, amy, cy]);
    expect(sortRoster(all, 'price-asc')).toEqual([amy, bo, cy]);
  });

  it('ranks same-category creators as most similar', () => {
    expect(similarCreators(all, 'Amy', 2)).toEqual([bo, cy]);
    expect(similarCreators(all, 'nobody', 2)).toEqual([]);
  });

  it('detects rosters by majority', () => {
    const people = all.map((e) => e.entity);
    expect(isRoster(people)).toBe(true);
    expect(isRoster([...people, ...['x', 'y', 'z'].map((i) => person(i, {}))])).toBe(false);
  });

  it('writes a brief that adds up', () => {
    const brief = quoteBrief([amy, bo], { Amy: { line: 1, qty: 3 } }, (id) => `/${id}`);
    expect(brief).toContain('3 × 30s UGC video: $495');
    expect(brief).toContain('Estimated total: $745 USD');
  });
});
