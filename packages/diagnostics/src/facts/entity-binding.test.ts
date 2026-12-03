import { describe, expect, it } from 'vitest';
import { createDetectorEnvironment } from '../detectors/detector-environment.js';
import { bindClaimToCollection, normalizedEntityText } from './entity-binding.js';

const lexicon = createDetectorEnvironment().lexicon;

describe('normalizedEntityText', () => {
  it('collapses writing and inflection variants', () => {
    for (const text of ['T-Shirt', 'T-shirt', 't shirt', 'Tshirts', 't-shirt']) {
      expect(normalizedEntityText(text)).toBe('tshirt');
    }
  });
});

describe('bindClaimToCollection', () => {
  it('binds on text identity', () => {
    const binding = bindClaimToCollection({
      claimHead: 'variant',
      claimSubject: ['variant'],
      collectionPath: ['variants', 'available'],
      collectionEntityKey: 'variant',
      payload: { variants: {} },
      lexicon,
    });
    expect(binding?.evidence).toContain('matches collection key');
  });

  it('binds on a name/title value in an ancestor record', () => {
    const payload = {
      name: 'T-Shirt',
      variants: { '1': { available: true }, '2': { available: false } },
    };
    const binding = bindClaimToCollection({
      claimHead: 't-shirt',
      claimSubject: ['available', 't-shirt', 'options'],
      collectionPath: ['variants', 'available'],
      collectionEntityKey: 'variant',
      payload,
      lexicon,
    });
    expect(binding?.evidence).toContain('name evidence');
    expect(binding?.evidence).toContain('T-Shirt');
  });

  it('binds head noun through a collection-noun alias group', () => {
    const payload = { variants: { '1': { available: true } } };
    const binding = bindClaimToCollection({
      claimHead: 'option',
      claimSubject: ['option'],
      collectionPath: ['variants', 'available'],
      collectionEntityKey: 'variant',
      payload,
      lexicon,
    });
    expect(binding?.evidence).toContain('collection-noun alias');
    expect(binding?.evidence).toContain('collection.variant');
  });

  it('binds via a subject noun when the head itself has no alias', () => {
    const payload = { variants: { '1': { available: true } } };
    const binding = bindClaimToCollection({
      claimHead: 'garment',
      claimSubject: ['garment', 'option'],
      collectionPath: ['variants', 'available'],
      collectionEntityKey: 'variant',
      payload,
      lexicon,
    });
    expect(binding?.evidence).toContain('claim subject "option"');
  });

  it('does not bind an unrelated collection', () => {
    const binding = bindClaimToCollection({
      claimHead: 'payment',
      claimSubject: ['payment'],
      collectionPath: ['variants', 'available'],
      collectionEntityKey: 'variant',
      payload: { variants: {} },
      lexicon,
    });
    expect(binding).toBeNull();
  });
});
