const express = require('express');
const router  = express.Router();
const { getPool, sql } = require('../db');

// 메타 API 인메모리 캐시 (sites, keywords, stats는 자주 변하지 않음)
const _cache = { sites: null, keywords: null, stats: null };
const _cacheAt = { sites: 0, keywords: 0, stats: 0 };
const TTL = { sites: 10 * 60 * 1000, keywords: 10 * 60 * 1000, stats: 60 * 60 * 1000 };

function getCached(key) {
  return (_cache[key] && Date.now() - _cacheAt[key] < TTL[key]) ? _cache[key] : null;
}
function setCache(key, data) {
  _cache[key] = data;
  _cacheAt[key] = Date.now();
}

/**
 * GET /api/papers
 * Query params:
 *   skip          - 건너뛸 행 수 (DevExtreme CustomStore 페이징)
 *   take          - 가져올 행 수
 *   search        - title/authors/abstract/keyword 통합 검색 (선택)
 *   keyword       - keyword 필드 LIKE 검색 (선택)
 *   site          - site_name 필드 LIKE 검색 (선택)
 *   date_from     - published_date 시작 (YYYY-MM-DD, 선택)
 *   date_to       - published_date 종료 (YYYY-MM-DD, 선택)
 *   min_citations - citation_count 최소값 (선택)
 *   sort          - 정렬 필드명 (선택, 기본: loaded_at)
 *   order         - asc | desc (기본: desc)
 *
 * Response: { data: [...], totalCount: N }
 */
router.get('/', async (req, res) => {
  try {
    const pool    = await getPool();
    const skip    = parseInt(req.query.skip  || '0',  10);
    const take    = parseInt(req.query.take  || '20', 10);
    const search  = (req.query.search  || '').trim();
    const keyword = (req.query.keyword || '').trim();
    const site    = (req.query.site    || '').trim();
    const dateFrom     = (req.query.date_from || '').trim();
    const dateTo       = (req.query.date_to   || '').trim();
    const minCitations = parseInt(req.query.min_citations || '0', 10);

    // 허용된 정렬 컬럼만 사용 (SQL Injection 방지)
    const allowedSorts = ['loaded_at', 'published_date', 'title', 'site_name', 'journal', 'seq', 'citation_count'];
    const sortCol  = allowedSorts.includes(req.query.sort) ? req.query.sort : 'seq';
    const sortDir  = req.query.order === 'asc' ? 'ASC' : 'DESC';

    // 조건 없을 때 — 빠른 경로: TOP N + 인덱스 직접 사용, COUNT 생략
    if (!search && !keyword && !site && !dateFrom && !dateTo) {
      const fastResult = await pool.request()
        .input('take', sql.Int, take)
        .query(`
          SELECT TOP (@take)
            seq,
            url,
            site_name,
            keyword,
            paper_number,
            title,
            LEFT(authors, 300)  AS authors,
            published_date,
            LEFT(abstract, 200) AS abstract,
            doi,
            citation_count,
            journal,
            extracted_at,
            loaded_at
          FROM [dbo].[pre_table] WITH (NOLOCK)
          ORDER BY published_date DESC
        `);
      return res.json({ data: fastResult.recordset, totalCount: null });
    }

    // 조건 있을 때 — 기존 경로: OFFSET/FETCH + COUNT(*) OVER()
    const conditions = [];
    if (search)   conditions.push('(title LIKE @search OR authors LIKE @search OR abstract LIKE @search OR keyword LIKE @search)');
    if (keyword)  conditions.push('keyword LIKE @keyword');
    if (site)     conditions.push('site_name LIKE @site');
    if (dateFrom) conditions.push('published_date >= @dateFrom');
    if (dateTo)   conditions.push('published_date <= @dateTo');
    const where = `WHERE ${conditions.join(' AND ')}`;

    const dbReq = pool.request();
    if (search)   dbReq.input('search',  sql.NVarChar, `%${search}%`);
    if (keyword)  dbReq.input('keyword', sql.NVarChar, `%${keyword}%`);
    if (site)     dbReq.input('site',    sql.NVarChar, `%${site}%`);
    if (dateFrom) dbReq.input('dateFrom', sql.Date, dateFrom);
    if (dateTo)   dbReq.input('dateTo',   sql.Date, dateTo);
    dbReq.input('skip', sql.Int, skip);
    dbReq.input('take', sql.Int, take);

    const dataResult = await dbReq.query(`
      SELECT
        COUNT(*) OVER()        AS totalCount,
        seq,
        url,
        site_name,
        keyword,
        paper_number,
        title,
        LEFT(authors, 300)     AS authors,
        published_date,
        LEFT(abstract, 200)    AS abstract,
        doi,
        citation_count,
        journal,
        extracted_at,
        loaded_at
      FROM [dbo].[pre_table] WITH (NOLOCK)
      ${where}
      ORDER BY ${sortCol} ${sortDir}
      OFFSET @skip ROWS
      FETCH NEXT @take ROWS ONLY
    `);

    const totalCount = dataResult.recordset.length > 0
      ? dataResult.recordset[0].totalCount
      : 0;

    res.json({ data: dataResult.recordset, totalCount });
  } catch (err) {
    console.error('[GET /api/papers]', err);
    res.status(500).json({ error: String(err) });
  }
});

/**
 * GET /api/papers/meta/sites
 * site_name 목록 조회 (필터 드롭다운용)
 * 주의: /:seq 보다 먼저 등록해야 'meta'가 seq로 처리되지 않음
 */
router.get('/meta/sites', async (req, res) => {
  const cached = getCached('sites');
  if (cached) return res.json(cached);
  try {
    const pool   = await getPool();
    const result = await pool.request().query(`
      SELECT DISTINCT site_name
      FROM [dbo].[pre_table]
      WHERE site_name IS NOT NULL
      ORDER BY site_name
    `);
    const data = result.recordset.map(r => r.site_name);
    setCache('sites', data);
    res.json(data);
  } catch (err) {
    console.error('[GET /api/papers/meta/sites]', err.message);
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/papers/meta/stats
 * 전체 DB 집계 통계 (대시보드 KPI용)
 */
router.get('/meta/stats', async (req, res) => {
  const cached = getCached('stats');
  if (cached) return res.json(cached);
  try {
    const pool   = await getPool();
    const result = await pool.request().query(`
      SELECT
        COUNT(*)                                                              AS total_papers,
        COUNT(DISTINCT site_name)                                             AS total_sites,
        COUNT(DISTINCT keyword)                                               AS total_keywords,
        MAX(loaded_at)                                                        AS last_crawled_at,
        SUM(CASE WHEN loaded_at >= DATEADD(day,-7,GETDATE()) THEN 1 ELSE 0 END) AS new_this_week,
        AVG(CAST(ISNULL(citation_count,0) AS FLOAT))                          AS avg_citations,
        MAX(citation_count)                                                   AS max_citations
      FROM [dbo].[pre_table] WITH (NOLOCK)
    `);
    const data = result.recordset[0];
    setCache('stats', data);
    res.json(data);
  } catch (err) {
    console.error('[GET /api/papers/meta/stats]', err.message);
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/papers/meta/keywords
 * keyword 목록 조회 (태그 클라우드용)
 */
router.get('/meta/keywords', async (req, res) => {
  const cached = getCached('keywords');
  if (cached) return res.json(cached);
  try {
    const pool   = await getPool();
    const result = await pool.request().query(`
      SELECT keyword, COUNT(*) AS cnt
      FROM [dbo].[pre_table] WITH (NOLOCK)
      WHERE keyword IS NOT NULL AND keyword <> ''
      GROUP BY keyword
      ORDER BY cnt DESC
    `);
    setCache('keywords', result.recordset);
    res.json(result.recordset);
  } catch (err) {
    console.error('[GET /api/papers/meta/keywords]', err.message);
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/papers/:seq
 * 논문 단건 상세 조회
 */
router.get('/:seq', async (req, res) => {
  try {
    const pool = await getPool();
    const seq  = parseInt(req.params.seq, 10);

    if (isNaN(seq)) {
      return res.status(400).json({ error: 'seq는 숫자여야 합니다.' });
    }

    const result = await pool.request()
      .input('seq', sql.Int, seq)
      .query(`
        SELECT
          seq, url, site_name, keyword, paper_number,
          title, authors, published_date, abstract,
          doi, citation_count, journal, extracted_at, loaded_at
        FROM [dbo].[pre_table]
        WHERE seq = @seq
      `);

    if (result.recordset.length === 0) {
      return res.status(404).json({ error: '논문을 찾을 수 없습니다.' });
    }

    res.json(result.recordset[0]);
  } catch (err) {
    console.error('[GET /api/papers/:seq]', err.message);
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
