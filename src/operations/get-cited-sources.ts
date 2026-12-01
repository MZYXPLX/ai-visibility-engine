import { mockPrefix } from '../schemas/common.js';
import { CitedSourcesInput, CitedSourcesOut } from '../schemas/insights.js';
import { getCitedSources } from '../services/sources.js';
import { defineOperation, plural } from './types.js';

export const getCitedSourcesOp = defineOperation({
  name: 'get_cited_sources',
  title: 'Get the sources AI answers cite',
  description:
    'Which websites the AI answers cite, most cited first, with the URLs behind each domain and which engines cited them. Each domain is labelled brand, competitor or null (third party). Default: the latest finished scan. Use domain to list every URL for one site. Counts are answers, not citations. isMock: true means the result includes made-up mock-engine answers.',
  tag: 'insights',
  mcp: true,
  readOnly: true,
  example: { brandId: '00000000-0000-4000-8000-000000000000', limit: 10 },
  input: CitedSourcesInput,
  output: CitedSourcesOut,
  run: (ctx, input) => getCitedSources(ctx.db, input),
  summarize: (out) => {
    if (!out.scan) return 'No finished scan yet. Run one with run_scan.';
    const top = out.domains
      .slice(0, 3)
      .map((d) => `${d.domain} (${d.answers}${d.owner ? `, ${d.owner}` : ''})`)
      .join(', ');
    const own = out.domains.find((d) => d.owner === 'brand');
    return `${mockPrefix(out.isMock)}Scan #${out.scan.seq}: ${plural(out.totalDomains, 'domain')} cited across ${plural(out.analysedAnswers, 'answer')}. Top: ${top || 'none'}. Own site ${own ? `cited in ${plural(own.answers, 'answer')}` : 'not in the list'}.`;
  },
});
