const express = require('express');
const router  = express.Router();
const { getPool, sql } = require('../db');

// GET /api/categories
router.get('/', async (req, res) => {
  try {
    const pool   = await getPool();
    const result = await pool.request().query(`
      SELECT category_id, equipment, method, keywords, description, created_at
      FROM [dbo].[analysis_category]
      ORDER BY equipment, method
    `);
    res.json(result.recordset);
  } catch (err) {
    console.error('[GET /api/categories]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/categories
router.post('/', async (req, res) => {
  const { equipment, method, keywords, description } = req.body;
  if (!equipment || !method || !keywords) {
    return res.status(400).json({ error: 'equipment, method, keywords 필수' });
  }
  try {
    const pool   = await getPool();
    const result = await pool.request()
      .input('equipment',   sql.NVarChar, equipment)
      .input('method',      sql.NVarChar, method)
      .input('keywords',    sql.NVarChar, keywords)
      .input('description', sql.NVarChar, description || null)
      .query(`
        INSERT INTO [dbo].[analysis_category] (equipment, method, keywords, description)
        OUTPUT INSERTED.*
        VALUES (@equipment, @method, @keywords, @description)
      `);
    res.status(201).json(result.recordset[0]);
  } catch (err) {
    console.error('[POST /api/categories]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// PUT /api/categories/:id
router.put('/:id', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: 'id는 숫자여야 합니다.' });

  const { equipment, method, keywords, description } = req.body;
  try {
    const pool   = await getPool();
    const result = await pool.request()
      .input('id',          sql.Int,      id)
      .input('equipment',   sql.NVarChar, equipment)
      .input('method',      sql.NVarChar, method)
      .input('keywords',    sql.NVarChar, keywords)
      .input('description', sql.NVarChar, description || null)
      .query(`
        UPDATE [dbo].[analysis_category]
        SET equipment=@equipment, method=@method, keywords=@keywords, description=@description
        OUTPUT INSERTED.*
        WHERE category_id=@id
      `);
    if (result.recordset.length === 0) return res.status(404).json({ error: '없음' });
    res.json(result.recordset[0]);
  } catch (err) {
    console.error('[PUT /api/categories/:id]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/categories/:id
router.delete('/:id', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: 'id는 숫자여야 합니다.' });
  try {
    const pool = await getPool();
    await pool.request()
      .input('id', sql.Int, id)
      .query('DELETE FROM [dbo].[analysis_category] WHERE category_id=@id');
    res.json({ ok: true });
  } catch (err) {
    console.error('[DELETE /api/categories/:id]', err.message);
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
