import { describe, expect, it } from 'vitest';
import { BRAND_KEY, detect, type DetectInput } from '../../src/extraction/detect.js';
import { citationDomain, citedDomains, registrableDomain } from '../../src/extraction/domains.js';

const brand = { name: 'Vivid Ads', aliases: [{ value: 'Vivid' }], domains: ['vividads.com.au'] };
const competitors = [
  {
    id: 'c1',
    name: 'Competitor One',
    aliases: [{ value: 'C-One' }],
    domains: ['competitor-one.example'],
  },
  { id: 'c2', name: 'Vivid Signs', aliases: [], domains: ['vivid-signs.example'] },
];

function run(text: string, citations: DetectInput['citations'] = []) {
  return detect({ text, citations, brand, competitors });
}

describe('registrableDomain', () => {
  it.each([
    ['https://www.vividads.com.au/quote?x=1', 'vividads.com.au'],
    ['www.example.com.au', 'example.com.au'],
    ['shop.example.co.uk', 'example.co.uk'],
    ['WWW.Example.COM', 'example.com'],
    ['https://www.acme-signage.example/', 'acme-signage.example'],
    ['myshop.myshopify.com', 'myshop.myshopify.com'],
    ['http://localhost:3000', null],
    ['https://192.168.1.1/', null],
    ['', null],
  ])('%s → %s', (input, expected) => {
    expect(registrableDomain(input)).toBe(expected);
  });
});

describe('citation domains', () => {
  it('uses the adapter domain, skips unknown (null) domains, and never counts redirect hosts', () => {
    const redirect = 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/x';
    expect(citationDomain({ url: redirect, domain: 'www.Acme.example' })).toBe('acme.example');
    expect(citationDomain({ url: redirect, domain: null })).toBeNull();
    expect(citationDomain({ url: 'https://blog.acme.example/a' })).toBe('acme.example');
    expect(
      citedDomains([
        { url: 'https://a.example/1' },
        { url: 'https://www.a.example/2' },
        { url: redirect, domain: null },
        { url: 'https://b.example.com.au/' },
      ]),
    ).toEqual(['a.example', 'example.com.au']);
  });
});

describe('detect', () => {
  it('finds names case-insensitively with word boundaries', () => {
    expect(run('We liked VIVID ADS a lot.').brandMentioned).toBe(true);
    expect(run("vivid's prices are fair").brandMentioned).toBe(true);
    expect(run('(Vivid) was quick').brandMentioned).toBe(true);
    expect(run('The colours were vividly printed.').brandMentioned).toBe(false);
    expect(run('Try TriVivid instead.').brandMentioned).toBe(false);
  });

  it('matches names across any whitespace', () => {
    expect(run('Vivid\n  Ads did our banners').mentioned[0]).toMatchObject({ key: BRAND_KEY });
  });

  it('finds domains in text, with or without a subdomain, but not lookalikes', () => {
    expect(run('Order at www.vividads.com.au today').brandMentioned).toBe(true);
    expect(run('See https://VividAds.com.au/quote').brandMentioned).toBe(true);
    expect(run('notvividads.com.au is unrelated').brandMentioned).toBe(false);
    expect(run('vividads.com.au.evil.example is a scam').brandMentioned).toBe(false);
  });

  it('lets the longer overlapping match win (brand alias inside a competitor name)', () => {
    const d = run('Vivid Signs is popular.');
    expect(d.brandMentioned).toBe(false);
    expect(d.mentioned.map((m) => m.key)).toEqual(['c2']);
    const both = run('Vivid Signs and Vivid are both fine.');
    expect(both.mentioned.map((m) => m.key)).toEqual(['c2', BRAND_KEY]);
  });

  it('orders entities by first occurrence and finds competitor aliases', () => {
    const d = run('C-One is cheap. Vivid Ads is fast. Competitor One again.');
    expect(d.mentioned).toEqual([
      { key: 'c1', firstIndex: 0, matched: 'C-One' },
      { key: BRAND_KEY, firstIndex: 16, matched: 'Vivid Ads' },
    ]);
  });

  it('marks the brand cited only when its own domain is among the citations', () => {
    expect(run('text', [{ url: 'https://blog.vividads.com.au/post' }]).brandCited).toBe(true);
    expect(run('text', [{ url: 'https://vividads.com.au.evil.example/' }]).brandCited).toBe(false);
    expect(run('text', [{ url: 'https://competitor-one.example/' }]).brandCited).toBe(false);
  });

  it('matches a caseSensitive alias only with the exact capitalisation', () => {
    const csBrand = {
      name: 'Vivid Ads',
      aliases: [{ value: 'Vivid', caseSensitive: true }],
      domains: ['vividads.com.au'],
    };
    const d = (text: string) => detect({ text, citations: [], brand: csBrand, competitors: [] });
    expect(d('Vivid printed our banners.').brandMentioned).toBe(true);
    expect(d('Use vivid colours on signs.').brandMentioned).toBe(false);
    expect(d('VIVID colours everywhere').brandMentioned).toBe(false);
    // the name itself stays case-insensitive
    expect(d('vivid ads printed our banners.').brandMentioned).toBe(true);
  });

  it('handles regex characters and non-English names', () => {
    const d = detect({
      text: 'Signs & Co. (Pty) and Café Druck are listed.',
      citations: [],
      brand: { name: 'Café Druck', aliases: [], domains: [] },
      competitors: [{ id: 'x', name: 'Signs & Co. (Pty)', aliases: [], domains: [] }],
    });
    expect(d.mentioned.map((m) => m.key)).toEqual(['x', BRAND_KEY]);
  });
});
