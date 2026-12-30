import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { calculateChildSupport } from '@/lib/calculator/child-support';
import { getAllWinCases, getWinCaseBySlug, parseCaseDetail } from '@/lib/contentful/cases';
import { getAllBlogPosts, getBlogPostBySlug } from '@/lib/contentful/client';
import { getPrecedent, LawApiError, searchPrecedents, toPlainText } from '@/lib/law-api';
import { SITE_URL } from '@/lib/seo';

// 외부에 공개되는 서버이므로 이미 사이트에 공개된 정보를 읽는 도구만 둔다.
// 상담 신청(개인정보)·AI 검색(호출당 비용)은 인증 없이 추가하지 않는다.

const DISCLAIMER = '일반적인 법률 정보이며, 개별 사안에 대한 법률 조언이 아닙니다.';
const FULL_TEXT_LIMIT = 30_000;
const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true };

const ok = (data: object) => ({
  content: [{ type: 'text' as const, text: JSON.stringify({ ...data, notice: DISCLAIMER }, null, 2) }],
});

const fail = (message: string) => ({ content: [{ type: 'text' as const, text: message }], isError: true });

/** 내부 오류 메시지가 외부로 새지 않도록 LawApiError 외에는 일반 문구로 바꾼다. */
async function guard<T>(name: string, run: () => Promise<T>) {
  try {
    return await run();
  } catch (e) {
    console.error(`[mcp/${name}]`, e);
    return fail(e instanceof LawApiError ? e.message : '요청을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.');
  }
}

/** 공백으로 나눈 모든 단어가 포함된 항목만 남긴다. */
function matches(query: string | undefined, ...fields: (string | undefined)[]) {
  const text = fields.filter(Boolean).join(' ').toLowerCase();
  return (query ?? '').toLowerCase().split(/\s+/).every((word) => text.includes(word));
}

interface RichTextNode {
  nodeType: string;
  value?: string;
  content?: RichTextNode[];
}

function richTextToPlain(node: RichTextNode): string {
  if (node.value !== undefined) return node.value;
  const children = (node.content ?? []).map(richTextToPlain);
  if (node.nodeType === 'table-row') return `${children.map((c) => c.trim()).join(' | ')}\n`;
  const text = children.join('');
  const heading = /^heading-(\d)$/.exec(node.nodeType);
  if (heading) return `${'#'.repeat(Number(heading[1]))} ${text}\n\n`;
  if (node.nodeType === 'list-item') return `- ${text.trim()}\n`;
  if (node.nodeType === 'paragraph' || node.nodeType === 'table' || node.nodeType.endsWith('-list')) return `${text}\n\n`;
  return text;
}

export function createMcpServer() {
  const server = new McpServer(
    { name: 'ohsoojin-law', version: '1.0.0' },
    {
      instructions:
        '오수진 변호사 사이트(ohsoojin.com)의 공개 정보를 조회합니다. 판례 검색, 승소사례, 법률 블로그, 양육비 계산을 제공합니다. ' +
        '검색 도구로 id/slug를 찾은 뒤 상세 도구로 본문을 읽으세요. 답변에는 사건번호나 url을 출처로 밝히세요. ' + DISCLAIMER,
    },
  );

  server.registerTool(
    'search_precedents',
    {
      title: '판례 검색',
      description:
        '국가법령정보센터의 대법원 판례를 최신순으로 검색합니다. 공백으로 나눈 단어를 모두 포함하는 AND 검색이므로 1~3개의 법률 용어를 쓰세요. 예: "재산분할 기여도".',
      inputSchema: {
        query: z.string().trim().min(1).max(100),
        scope: z.enum(['title', 'full_text']).default('full_text').describe('사건명만 검색할지, 본문까지 검색할지'),
        page: z.number().int().min(1).max(100).default(1),
        limit: z.number().int().min(1).max(30).default(10),
      },
      annotations: { ...READ_ONLY, openWorldHint: true },
    },
    ({ query, scope, page, limit }) =>
      guard('search_precedents', async () => {
        const res = await searchPrecedents({ query, search: scope === 'title' ? '1' : '2', page, display: limit });
        return ok({
          total: res.total,
          page: res.page,
          items: res.items.map((p) => ({ ...p, url: `${SITE_URL}/precedents/${p.id}` })),
        });
      }),
  );

  server.registerTool(
    'get_precedent',
    {
      title: '판례 상세',
      description: 'search_precedents에서 얻은 id로 판시사항, 판결요지, 참조조문을 조회합니다. 판결 전문은 include_full_text로 요청합니다.',
      inputSchema: {
        id: z.string().regex(/^\d{1,12}$/),
        include_full_text: z.boolean().default(false),
      },
      annotations: { ...READ_ONLY, openWorldHint: true },
    },
    ({ id, include_full_text }) =>
      guard('get_precedent', async () => {
        const p = await getPrecedent(id);
        if (!p) return fail(`판례를 찾을 수 없습니다: ${id}`);
        const fullText = toPlainText(p.content);
        return ok({
          ...p,
          issue: toPlainText(p.issue),
          summary: toPlainText(p.summary),
          refStatutes: toPlainText(p.refStatutes),
          refCases: toPlainText(p.refCases),
          content: include_full_text ? fullText.slice(0, FULL_TEXT_LIMIT) : undefined,
          contentTruncated: include_full_text ? fullText.length > FULL_TEXT_LIMIT : undefined,
          url: `${SITE_URL}/precedents/${p.id}`,
          source: '국가법령정보센터',
        });
      }),
  );

  server.registerTool(
    'search_win_cases',
    {
      title: '승소사례 검색',
      description: '오수진 변호사의 승소사례를 제목·요약·태그로 검색합니다. query를 비우면 최신 사례를 반환합니다.',
      inputSchema: {
        query: z.string().trim().max(100).optional(),
        category: z.enum(['가사', '민사', '보전·집행', '행정', '형사', '기타']).optional(),
        limit: z.number().int().min(1).max(30).default(10),
      },
      annotations: { ...READ_ONLY, openWorldHint: false },
    },
    ({ query, category, limit }) =>
      guard('search_win_cases', async () => {
        const found = (await getAllWinCases()).filter(
          (c) => (!category || c.category === category) && matches(query, c.title, c.summary, c.originalTag),
        );
        return ok({
          total: found.length,
          items: found.slice(0, limit).map(({ slug, title, category, summary, publishedAt }) => ({
            slug, title, category, summary, publishedAt, url: `${SITE_URL}/cases/${slug}`,
          })),
        });
      }),
  );

  server.registerTool(
    'get_win_case',
    {
      title: '승소사례 상세',
      description: 'search_win_cases에서 얻은 slug로 사건, 쟁점, 결과, 의의를 조회합니다.',
      inputSchema: { slug: z.string().min(1).max(200) },
      annotations: { ...READ_ONLY, openWorldHint: false },
    },
    ({ slug }) =>
      guard('get_win_case', async () => {
        const c = await getWinCaseBySlug(slug);
        if (!c) return fail(`승소사례를 찾을 수 없습니다: ${slug}`);
        return ok({
          slug: c.slug,
          title: c.title,
          category: c.category,
          summary: c.summary,
          publishedAt: c.publishedAt,
          detail: parseCaseDetail(c.caseDetail),
          url: `${SITE_URL}/cases/${c.slug}`,
        });
      }),
  );

  server.registerTool(
    'search_blog_posts',
    {
      title: '법률 블로그 검색',
      description: '공개된 법률 블로그 글을 제목·요약·카테고리·태그로 검색합니다. query를 비우면 최신 글을 반환합니다.',
      inputSchema: {
        query: z.string().trim().max(100).optional(),
        limit: z.number().int().min(1).max(30).default(10),
      },
      annotations: { ...READ_ONLY, openWorldHint: false },
    },
    ({ query, limit }) =>
      guard('search_blog_posts', async () => {
        const found = (await getAllBlogPosts()).filter((p) =>
          matches(query, p.title, p.excerpt, p.category, p.tags?.join(' ')),
        );
        return ok({
          total: found.length,
          items: found.slice(0, limit).map(({ slug, title, excerpt, category, tags, publishedAt }) => ({
            slug, title, excerpt, category, tags, publishedAt, url: `${SITE_URL}/blog/${slug}`,
          })),
        });
      }),
  );

  server.registerTool(
    'get_blog_post',
    {
      title: '법률 블로그 본문',
      description: 'search_blog_posts에서 얻은 slug로 글 본문을 조회합니다.',
      inputSchema: { slug: z.string().min(1).max(200) },
      annotations: { ...READ_ONLY, openWorldHint: false },
    },
    ({ slug }) =>
      guard('get_blog_post', async () => {
        const p = await getBlogPostBySlug(slug);
        if (!p) return fail(`글을 찾을 수 없습니다: ${slug}`);
        return ok({
          slug: p.slug,
          title: p.title,
          author: p.author,
          publishedAt: p.publishedAt,
          content: richTextToPlain(p.content as unknown as RichTextNode).trim(),
          url: `${SITE_URL}/blog/${p.slug}`,
        });
      }),
  );

  server.registerTool(
    'calculate_child_support',
    {
      title: '양육비 계산',
      description:
        '부모의 월 소득과 자녀 수·연령대로 예상 양육비 범위를 계산합니다. 금액 단위는 모두 만원/월입니다. 부담액은 소득이 많은 쪽을 비양육자로 가정한 추정치입니다.',
      inputSchema: {
        father_income: z.number().min(0).max(100_000).describe('아버지 월 소득 (만원)'),
        mother_income: z.number().min(0).max(100_000).describe('어머니 월 소득 (만원)'),
        children_count: z.number().int().min(1).max(3).describe('자녀 수. 3은 3명 이상을 뜻함'),
        child_age: z
          .enum(['young', 'elementary', 'middle', 'high'])
          .describe('young=0~5세, elementary=6~11세, middle=12~14세, high=15~18세'),
      },
      annotations: { ...READ_ONLY, openWorldHint: false },
    },
    async ({ father_income, mother_income, children_count, child_age }) =>
      ok({
        unit: '만원/월',
        ...calculateChildSupport({
          fatherIncome: father_income,
          motherIncome: mother_income,
          childrenCount: children_count,
          childAge: child_age,
        }),
        url: `${SITE_URL}/calculator`,
      }),
  );

  return server;
}
