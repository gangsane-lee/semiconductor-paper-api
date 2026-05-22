const express = require('express');
const router  = express.Router();
const { getPool, sql } = require('../db');

// GET /api/requests?status=&skip=&take=
router.get('/', async (req, res) => {
  try {
    const pool   = await getPool();
    const skip   = parseInt(req.query.skip || '0', 10);
    const take   = parseInt(req.query.take || '50', 10);
    const status = (req.query.status || '').trim();

    const conditions = [];
    const dbReq = pool.request();
    if (status) {
      conditions.push('r.status = @status');
      dbReq.input('status', sql.NVarChar, status);
    }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    dbReq.input('skip', sql.Int, skip);
    dbReq.input('take', sql.Int, take);

    const result = await dbReq.query(`
      SELECT
        COUNT(*) OVER()  AS totalCount,
        r.request_id, r.title, r.requester,
        r.status, r.priority, r.due_date,
        r.sample_info, r.note, r.created_at, r.updated_at,
        c.category_id, c.equipment, c.method, c.keywords
      FROM [dbo].[analysis_request] r
      LEFT JOIN [dbo].[analysis_category] c ON c.category_id = r.category_id
      ${where}
      ORDER BY r.priority ASC, r.created_at DESC
      OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY
    `);

    const totalCount = result.recordset.length > 0 ? result.recordset[0].totalCount : 0;
    res.json({ data: result.recordset, totalCount });
  } catch (err) {
    console.error('[GET /api/requests]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/requests
router.post('/', async (req, res) => {
  const { title, requester, category_id, sample_info, status, priority, due_date, note } = req.body;
  if (!title || !requester) {
    return res.status(400).json({ error: 'title, requester 필수' });
  }
  try {
    const pool   = await getPool();
    const result = await pool.request()
      .input('title',       sql.NVarChar, title)
      .input('requester',   sql.NVarChar, requester)
      .input('category_id', sql.Int,      category_id || null)
      .input('sample_info', sql.NVarChar, sample_info || null)
      .input('status',      sql.NVarChar, status || 'PENDING')
      .input('priority',    sql.TinyInt,  priority || 2)
      .input('due_date',    sql.Date,     due_date || null)
      .input('note',        sql.NVarChar, note || null)
      .query(`
        INSERT INTO [dbo].[analysis_request]
          (title, requester, category_id, sample_info, status, priority, due_date, note)
        OUTPUT INSERTED.*
        VALUES (@title, @requester, @category_id, @sample_info, @status, @priority, @due_date, @note)
      `);
    res.status(201).json(result.recordset[0]);
  } catch (err) {
    console.error('[POST /api/requests]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// PUT /api/requests/:id
router.put('/:id', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: 'id는 숫자' });

  const { title, requester, category_id, sample_info, status, priority, due_date, note } = req.body;
  try {
    const pool   = await getPool();
    const result = await pool.request()
      .input('id',          sql.Int,      id)
      .input('title',       sql.NVarChar, title)
      .input('requester',   sql.NVarChar, requester)
      .input('category_id', sql.Int,      category_id || null)
      .input('sample_info', sql.NVarChar, sample_info || null)
      .input('status',      sql.NVarChar, status)
      .input('priority',    sql.TinyInt,  priority)
      .input('due_date',    sql.Date,     due_date || null)
      .input('note',        sql.NVarChar, note || null)
      .query(`
        UPDATE [dbo].[analysis_request]
        SET title=@title, requester=@requester, category_id=@category_id,
            sample_info=@sample_info, status=@status, priority=@priority,
            due_date=@due_date, note=@note, updated_at=GETDATE()
        OUTPUT INSERTED.*
        WHERE request_id=@id
      `);
    if (result.recordset.length === 0) return res.status(404).json({ error: '없음' });
    res.json(result.recordset[0]);
  } catch (err) {
    console.error('[PUT /api/requests/:id]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/requests/:id
router.delete('/:id', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: 'id는 숫자' });
  try {
    const pool = await getPool();
    await pool.request()
      .input('id', sql.Int, id)
      .query('DELETE FROM [dbo].[analysis_request] WHERE request_id=@id');
    res.json({ ok: true });
  } catch (err) {
    console.error('[DELETE /api/requests/:id]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// GET /api/requests/:id/papers — 가중치 점수 기반 연관 논문 조회
// 점수: 설비명(title=40,abstract=25) > 분석법(20,12) > 키워드(10,6)
//       + LOG(citation+1) 품질 보정 + 180일 이내 최신성 +5점
router.get('/:id/papers', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: 'id는 숫자' });

  try {
    const pool = await getPool();

    const catResult = await pool.request()
      .input('id', sql.Int, id)
      .query(`
        SELECT c.equipment, c.method, c.keywords
        FROM [dbo].[analysis_request] r
        JOIN [dbo].[analysis_category] c ON c.category_id = r.category_id
        WHERE r.request_id = @id
      `);

    if (catResult.recordset.length === 0) return res.json([]);

    const { equipment, method, keywords } = catResult.recordset[0];

    // 설비명: "/" 또는 "," 구분 → 개별 토큰 (예: "FIB-SEM / DualBeam" → ["FIB-SEM","DualBeam"])
    const equipTerms = (equipment || '').split(/\s*[\/,]\s*/).map(t => t.trim()).filter(t => t.length > 1);
    // 분석법: "/" 또는 "," 구분 → 의미 있는 토큰 (3자 이상)
    const methodTerms = (method || '').split(/\s*[\/,]\s*/).map(t => t.trim()).filter(t => t.length > 2);
    // 카테고리 키워드: 쉼표 구분 문자열 그대로 사용
    const kwTerms = (keywords || '').split(',').map(t => t.trim()).filter(Boolean);

    if (equipTerms.length === 0 && methodTerms.length === 0 && kwTerms.length === 0) {
      return res.json([]);
    }

    const paperReq = pool.request();
    let scoreExpr = '0';
    const likeConds = [];

    // 설비명: title +40, abstract +25, keyword +8
    equipTerms.forEach((term, i) => {
      const p = `eq${i}`;
      paperReq.input(p, sql.NVarChar, `%${term}%`);
      scoreExpr += `
        + CASE WHEN p.title LIKE @${p} THEN 40 ELSE 0 END
        + CASE WHEN ISNULL(p.abstract,'') LIKE @${p} THEN 25 ELSE 0 END
        + CASE WHEN ISNULL(p.keyword,'') LIKE @${p} THEN 8 ELSE 0 END`;
      likeConds.push(`p.title LIKE @${p}`, `ISNULL(p.abstract,'') LIKE @${p}`);
    });

    // 분석법: title +20, abstract +12, keyword +5
    methodTerms.forEach((term, i) => {
      const p = `mt${i}`;
      paperReq.input(p, sql.NVarChar, `%${term}%`);
      scoreExpr += `
        + CASE WHEN p.title LIKE @${p} THEN 20 ELSE 0 END
        + CASE WHEN ISNULL(p.abstract,'') LIKE @${p} THEN 12 ELSE 0 END
        + CASE WHEN ISNULL(p.keyword,'') LIKE @${p} THEN 5 ELSE 0 END`;
      likeConds.push(`p.title LIKE @${p}`, `ISNULL(p.abstract,'') LIKE @${p}`);
    });

    // 카테고리 키워드: title +10, abstract +6, keyword +4
    kwTerms.forEach((term, i) => {
      const p = `kw${i}`;
      paperReq.input(p, sql.NVarChar, `%${term}%`);
      scoreExpr += `
        + CASE WHEN p.title LIKE @${p} THEN 10 ELSE 0 END
        + CASE WHEN ISNULL(p.abstract,'') LIKE @${p} THEN 6 ELSE 0 END
        + CASE WHEN ISNULL(p.keyword,'') LIKE @${p} THEN 4 ELSE 0 END`;
      likeConds.push(`p.title LIKE @${p}`, `ISNULL(p.abstract,'') LIKE @${p}`, `ISNULL(p.keyword,'') LIKE @${p}`);
    });

    const paperResult = await paperReq.query(`
      SELECT TOP 20
        p.seq, p.title, p.authors, p.journal, p.site_name,
        p.published_date, p.doi, p.citation_count, p.url, p.loaded_at,
        CAST(ROUND(
          ${scoreExpr}
          + ISNULL(LOG(CAST(p.citation_count AS FLOAT) + 1), 0)
          + CASE WHEN p.loaded_at > DATEADD(DAY, -180, GETDATE()) THEN 5 ELSE 0 END
        , 1) AS FLOAT) AS match_score
      FROM [dbo].[pre_table] p WITH (NOLOCK)
      WHERE ${likeConds.join(' OR ')}
      ORDER BY match_score DESC, p.citation_count DESC
    `);

    res.json(paperResult.recordset);
  } catch (err) {
    console.error('[GET /api/requests/:id/papers]', err.message);
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
