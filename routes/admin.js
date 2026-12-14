const express = require('express');
const router = express.Router();
const basicAuth = require('express-basic-auth');
const { parse } = require('csv-parse/sync');
const db = require('../config/db');
require('dotenv').config();

// Middleware Basic Auth
const adminUser = process.env.ADMIN_USERNAME || 'admin';
const adminPassword = process.env.ADMIN_PASSWORD || 'admin123';

const DEFAULT_KAS_SOURCES = {
  pemasukan_url: 'https://docs.google.com/spreadsheets/d/1K3pEuHQeIgoLYJoRdJSAHJhOy6jrw1vz/export?format=csv&gid=1202295943',
  pengeluaran_url: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vTy_CmWHQMX_WFXBw75P3hJ7YLZaK1_rDI6_rJAs5pIpPFtDoKV8ywa2o0r7B4Bjg/pub?gid=1556861564&single=true&output=csv',
};

function normalizeSpreadsheetCsvUrl(value) {
  const url = new URL(String(value || '').trim());
  if (url.protocol !== 'https:' || url.hostname !== 'docs.google.com' || !url.pathname.includes('/spreadsheets/d/')) {
    throw new Error('Gunakan link Google Sheets yang valid.');
  }

  if (url.pathname.endsWith('/pub')) {
    url.searchParams.set('output', 'csv');
    return url.toString();
  }

  const match = url.pathname.match(/\/spreadsheets\/d\/(?:e\/)?([^/]+)/);
  if (!match) throw new Error('Link spreadsheet tidak valid.');
  const gidFromHash = new URLSearchParams(url.hash.replace(/^#/, '')).get('gid');
  const gid = url.searchParams.get('gid') || gidFromHash || '0';
  return `https://docs.google.com/spreadsheets/d/${match[1]}/export?format=csv&gid=${encodeURIComponent(gid)}`;
}

async function getKasSpreadsheetSources() {
  const result = await db.execute('SELECT pemasukan_url, pengeluaran_url FROM kas_spreadsheet_sources WHERE id = 1');
  return { ...DEFAULT_KAS_SOURCES, ...(result.rows[0] || {}) };
}

router.use(
  basicAuth({
    users: { [adminUser]: adminPassword },
    challenge: true,
    realm: 'Portal Admin techiesnine (05TPLP009)',
    unauthorizedResponse: () => 'Akses ditolak: Autentikasi diperlukan untuk membuka Panel Admin.',
  })
);

const ALLOWED_TYPES = ['tugas', 'kas', 'mentari', 'matkul', 'tautan'];
const TABLE_MAP = {
  tugas: 'tugas',
  kas: 'kas',
  mentari: 'mentari',
  matkul: 'mata_kuliah',
  tautan: 'tautan_cepat',
};

// Pengelolaan kisi-kisi UAS
router.get('/kisi-kisi-uas', async (req, res) => {
  try {
    const [kisiRes, matkulRes] = await Promise.all([
      db.execute('SELECT * FROM kisi_kisi_uas ORDER BY matkul ASC, id DESC'),
      db.execute('SELECT * FROM mata_kuliah ORDER BY nama_matkul ASC')
    ]);
    res.render('pages/admin-kisi-kisi-uas', {
      title: 'Kelola Kisi-kisi UAS - techiesnine Admin',
      currentPage: 'admin-kisi-kisi-uas',
      status: req.query.status || null,
      kisiKisi: kisiRes.rows || [],
      mataKuliah: matkulRes.rows || [],
      isAdmin: true
    });
  } catch (error) {
    console.error('Error saat memuat kisi-kisi UAS admin:', error);
    res.redirect('/admin?status=gagal');
  }
});

router.post('/kisi-kisi-uas', async (req, res) => {
  const { matkul, deskripsi, link_materi } = req.body;
  if (!matkul?.trim() || !deskripsi?.trim()) {
    return res.redirect('/admin/kisi-kisi-uas?status=invalid');
  }
  const linkMateri = (link_materi || '').trim();
  if (linkMateri) {
    try {
      const parsedLink = new URL(linkMateri);
      if (!['http:', 'https:'].includes(parsedLink.protocol)) throw new Error('Unsupported URL protocol');
    } catch (error) {
      return res.redirect('/admin/kisi-kisi-uas?status=invalid');
    }
  }
  try {
    await db.execute({
      sql: 'INSERT INTO kisi_kisi_uas (matkul, judul, deskripsi, link_materi) VALUES (?, ?, ?, ?)',
      args: [matkul.trim(), '', deskripsi.trim(), linkMateri]
    });
    res.redirect('/admin/kisi-kisi-uas?status=sukses');
  } catch (error) {
    console.error('Error saat menyimpan kisi-kisi UAS:', error);
    res.redirect('/admin/kisi-kisi-uas?status=gagal');
  }
});

router.post('/kisi-kisi-uas/delete/:id', async (req, res) => {
  try {
    await db.execute({ sql: 'DELETE FROM kisi_kisi_uas WHERE id = ?', args: [req.params.id] });
    res.redirect('/admin/kisi-kisi-uas?status=dihapus');
  } catch (error) {
    console.error('Error saat menghapus kisi-kisi UAS:', error);
    res.redirect('/admin/kisi-kisi-uas?status=gagal');
  }
});

// ============================================================================
// 1. GET /admin - Ringkasan & Statistik Kelas (Bento Grid Dashboard)
// ============================================================================
router.get('/', async (req, res) => {
  try {
    const [tugasCountRes, kasSaldoRes, mentariCountRes, matkulCountRes, tautanCountRes] = await Promise.all([
      db.execute('SELECT COUNT(*) AS total FROM tugas'),
      db.execute("SELECT COALESCE(SUM(CASE WHEN LOWER(jenis) = 'pemasukan' THEN nominal ELSE -nominal END), 0) AS saldo FROM kas"),
      db.execute("SELECT COUNT(*) AS total FROM mentari WHERE LOWER(status) = 'buka'"),
      db.execute('SELECT COUNT(*) AS total FROM mata_kuliah'),
      db.execute("SELECT COUNT(*) AS total FROM tautan_cepat WHERE status = 'Aktif'"),
    ]);

    const stats = {
      totalTugas: Number(tugasCountRes.rows[0]?.total || 0),
      saldoKas: Number(kasSaldoRes.rows[0]?.saldo || 0),
      totalMentari: Number(mentariCountRes.rows[0]?.total || 0),
      totalMatkul: Number(matkulCountRes.rows[0]?.total || 0),
      totalTautan: Number(tautanCountRes.rows[0]?.total || 0),
    };

    res.render('pages/admin', {
      title: 'Ringkasan & Statistik - techiesnine Admin',
      currentPage: 'admin',
      status: req.query.status || null,
      stats,
      isAdmin: true,
    });
  } catch (error) {
    console.error('Error saat mengambil data ringkasan statistik admin:', error);
    res.render('pages/admin', {
      title: 'Ringkasan & Statistik - techiesnine Admin',
      currentPage: 'admin',
      status: req.query.status || null,
      stats: {
        totalTugas: 0,
        saldoKas: 0,
        totalMentari: 0,
        totalMatkul: 0,
        totalTautan: 0,
      },
      isAdmin: true,
    });
  }
});

// ============================================================================
// 2. GET LIST ROUTES - HALAMAN MANAJEMEN DATA TERPISAH (CRUD LISTS)
// ============================================================================

// GET /admin/tugas-list - Kelola Daftar Tugas Kuliah
router.get('/tugas-list', async (req, res) => {
  try {
    const result = await db.execute('SELECT * FROM tugas ORDER BY id DESC');
    res.render('pages/admin-list-tugas', {
      title: 'Kelola Tugas Kuliah - techiesnine Admin',
      currentPage: 'admin-tugas',
      status: req.query.status || null,
      tugas: result.rows || [],
      isAdmin: true,
    });
  } catch (error) {
    console.error('Error saat load daftar tugas:', error);
    res.render('pages/admin-list-tugas', {
      title: 'Kelola Tugas Kuliah - techiesnine Admin',
      currentPage: 'admin-tugas',
      status: 'gagal',
      tugas: [],
      isAdmin: true,
    });
  }
});

// GET /admin/kas-list - Kelola Buku Mutasi Kas
router.get('/kas', (req, res) => res.redirect('/admin/kas-list'));

router.get('/kas-list', async (req, res) => {
  try {
    await db.execute("UPDATE kas SET jenis = 'Pemasukan' WHERE keterangan LIKE '%Iuran%' OR LOWER(TRIM(jenis)) = 'pemasukan'");
    const [result, saldoRes, spreadsheetUrls] = await Promise.all([
      db.execute('SELECT * FROM kas ORDER BY tanggal DESC, id DESC'),
      db.execute("SELECT COALESCE(SUM(CASE WHEN LOWER(jenis) = 'pemasukan' THEN nominal ELSE -nominal END), 0) AS saldo FROM kas"),
      getKasSpreadsheetSources(),
    ]);
    res.render('pages/admin-list-kas', {
      title: 'Kelola Mutasi Kas - techiesnine Admin',
      currentPage: 'admin-kas',
      status: req.query.status || null,
      kas: result.rows || [],
      saldoKas: Number(saldoRes.rows[0]?.saldo || 0),
      spreadsheetUrls,
      isAdmin: true,
    });
  } catch (error) {
    console.error('Error saat load buku mutasi kas:', error);
    res.render('pages/admin-list-kas', {
      title: 'Kelola Mutasi Kas - techiesnine Admin',
      currentPage: 'admin-kas',
      status: 'gagal',
      kas: [],
      saldoKas: 0,
      spreadsheetUrls: DEFAULT_KAS_SOURCES,
      isAdmin: true,
    });
  }
});

// GET /admin/kas/pengeluaran - Pintasan Kelola Kas Pengeluaran
router.get('/kas/pengeluaran', (req, res) => {
  res.redirect('/admin/kas-list');
});

router.post('/kas/sumber-spreadsheet', async (req, res) => {
  try {
    const pemasukanUrl = normalizeSpreadsheetCsvUrl(req.body.pemasukan_url);
    const pengeluaranUrl = normalizeSpreadsheetCsvUrl(req.body.pengeluaran_url);
    await db.execute({
      sql: `INSERT INTO kas_spreadsheet_sources (id, pemasukan_url, pengeluaran_url)
            VALUES (1, ?, ?)
            ON CONFLICT(id) DO UPDATE SET pemasukan_url = excluded.pemasukan_url, pengeluaran_url = excluded.pengeluaran_url`,
      args: [pemasukanUrl, pengeluaranUrl],
    });
    res.redirect('/admin/kas-list?status=source_saved');
  } catch (error) {
    console.error('Error saat menyimpan sumber spreadsheet kas:', error);
    res.redirect('/admin/kas-list?status=source_error');
  }
});

// GET /admin/mentari-list - Kelola Sesi Mentari E-Learning
router.get('/mentari-list', async (req, res) => {
  try {
    const result = await db.execute('SELECT * FROM mentari ORDER BY id DESC');
    res.render('pages/admin-list-mentari', {
      title: 'Kelola Mentari E-Learning - techiesnine Admin',
      currentPage: 'admin-mentari',
      status: req.query.status || null,
      mentari: result.rows || [],
      isAdmin: true,
    });
  } catch (error) {
    console.error('Error saat load daftar mentari:', error);
    res.render('pages/admin-list-mentari', {
      title: 'Kelola Mentari E-Learning - techiesnine Admin',
      currentPage: 'admin-mentari',
      status: 'gagal',
      mentari: [],
      isAdmin: true,
    });
  }
});

// GET /admin/matkul-list - Kelola Daftar Mata Kuliah
router.get('/matkul-list', async (req, res) => {
  try {
    const result = await db.execute('SELECT * FROM mata_kuliah ORDER BY id ASC');
    res.render('pages/admin-list-matkul', {
      title: 'Kelola Mata Kuliah - techiesnine Admin',
      currentPage: 'admin-matkul',
      status: req.query.status || null,
      matkul: result.rows || [],
      isAdmin: true,
    });
  } catch (error) {
    console.error('Error saat load daftar mata kuliah:', error);
    res.render('pages/admin-list-matkul', {
      title: 'Kelola Mata Kuliah - techiesnine Admin',
      currentPage: 'admin-matkul',
      status: 'gagal',
      matkul: [],
      isAdmin: true,
    });
  }
});

// GET /admin/tautan-list - Kelola Daftar Tautan Cepat
router.get('/tautan-list', async (req, res) => {
  try {
    const result = await db.execute('SELECT * FROM tautan_cepat ORDER BY id DESC');
    res.render('pages/admin-list-tautan', {
      title: 'Kelola Tautan Cepat - techiesnine Admin',
      currentPage: 'admin-tautan',
      status: req.query.status || null,
      tautan: result.rows || [],
      tautanCepat: result.rows || [],
      isAdmin: true,
    });
  } catch (error) {
    console.error('Error saat load daftar tautan cepat:', error);
    res.render('pages/admin-list-tautan', {
      title: 'Kelola Tautan Cepat - techiesnine Admin',
      currentPage: 'admin-tautan',
      status: 'gagal',
      tautan: [],
      tautanCepat: [],
      isAdmin: true,
    });
  }
});

// ============================================================================
// 2. GET ROUTES - HALAMAN FORM TAMBAH TERPISAH (SINGLE PAGE PER TASK)
// ============================================================================

// GET /admin/tugas/add - Halaman Tambah Tugas Kuliah
router.get('/tugas/add', async (req, res) => {
  try {
    const matkulRes = await db.execute('SELECT * FROM mata_kuliah ORDER BY nama_matkul ASC');
    const matkul = matkulRes.rows || [];

    res.render('pages/admin-add-tugas', {
      title: 'Tambah Tugas Kuliah - techiesnine Admin',
      currentPage: 'admin',
      matkul,
      mataKuliah: matkul,
      isAdmin: true,
    });
  } catch (error) {
    console.error('Error saat load form tambah tugas:', error);
    res.render('pages/admin-add-tugas', {
      title: 'Tambah Tugas Kuliah - techiesnine Admin',
      currentPage: 'admin',
      matkul: [],
      mataKuliah: [],
      isAdmin: true,
    });
  }
});

// GET /admin/mentari/add - Halaman Tambah Sesi Mentari E-Learning
router.get('/mentari/add', async (req, res) => {
  try {
    const matkulRes = await db.execute('SELECT * FROM mata_kuliah ORDER BY nama_matkul ASC');
    const matkul = matkulRes.rows || [];

    res.render('pages/admin-add-mentari', {
      title: 'Tambah Sesi Mentari - techiesnine Admin',
      currentPage: 'admin',
      matkul,
      mataKuliah: matkul,
      isAdmin: true,
    });
  } catch (error) {
    console.error('Error saat load form tambah mentari:', error);
    res.render('pages/admin-add-mentari', {
      title: 'Tambah Sesi Mentari - techiesnine Admin',
      currentPage: 'admin',
      matkul: [],
      mataKuliah: [],
      isAdmin: true,
    });
  }
});

// GET /admin/kas/add - Halaman Catat Transaksi Kas
router.get('/kas/add', (req, res) => {
  res.render('pages/admin-add-kas', {
    title: 'Catat Transaksi Kas - techiesnine Admin',
    currentPage: 'admin',
    isAdmin: true,
  });
});

// GET /admin/matkul/add - Halaman Tambah Mata Kuliah
router.get('/matkul/add', (req, res) => {
  res.render('pages/admin-add-matkul', {
    title: 'Tambah Mata Kuliah - techiesnine Admin',
    currentPage: 'admin',
    isAdmin: true,
  });
});

// GET /admin/tautan/add - Halaman Tambah Tautan Cepat
router.get('/tautan/add', async (req, res) => {
  try {
    const matkulRes = await db.execute('SELECT * FROM mata_kuliah ORDER BY nama_matkul ASC');
    res.render('pages/admin-add-tautan', {
      title: 'Tambah Tautan Cepat - techiesnine Admin',
      currentPage: 'admin',
      mataKuliah: matkulRes.rows || [],
      isAdmin: true,
    });
  } catch (error) {
    res.redirect('/admin/tautan-list');
  }
});

// ============================================================================
// 3. CREATE ROUTES (POST /admin/tugas, POST /admin/kas, POST /admin/mentari, POST /admin/matkul)
// ============================================================================

// POST /admin/tugas - Tambah Tugas Baru
router.post('/tugas', async (req, res) => {
  try {
    const { matkul, tipe, judul, deskripsi, batas_waktu, link_drive, status } = req.body;

    await db.execute({
      sql: `INSERT INTO tugas (matkul, tipe, judul, deskripsi, batas_waktu, link_drive, status) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      args: [
        matkul || '',
        tipe || 'Individu',
        judul || '',
        deskripsi || '',
        batas_waktu || null,
        link_drive || '',
        status || 'Aktif',
      ],
    });

    res.redirect('/admin/tugas-list?status=tugas_sukses');
  } catch (error) {
    console.error('Error saat insert tugas:', error);
    res.redirect('/admin/tugas-list?status=gagal');
  }
});

// POST /admin/kas - Catat Transaksi Kas
router.post('/kas', async (req, res) => {
  try {
    const { tanggal, keterangan, jenis, nominal } = req.body;
    let finalJenis = (jenis && jenis.trim().toLowerCase() === 'pemasukan') || /iuran/i.test(keterangan || '')
      ? 'Pemasukan'
      : 'Pengeluaran';

    await db.execute({
      sql: `INSERT INTO kas (tanggal, keterangan, jenis, nominal) VALUES (?, ?, ?, ?)`,
      args: [
        tanggal || new Date().toISOString().split('T')[0],
        keterangan || '',
        finalJenis.trim(),
        parseInt(nominal, 10) || 0,
      ],
    });

    res.redirect('/admin/kas-list?status=kas_sukses');
  } catch (error) {
    console.error('Error saat insert kas:', error);
    res.redirect('/admin/kas-list?status=gagal');
  }
});

// POST /admin/kas/sync - Sinkronisasi Data Kas dari Google Spreadsheet (Multi-Sync Pemasukan & Pengeluaran)
router.post('/kas/sync', async (req, res) => {
  try {
    const sources = await getKasSpreadsheetSources();
    const [resMasuk, resKeluar] = await Promise.all([
      fetch(sources.pemasukan_url),
      fetch(sources.pengeluaran_url),
    ]);
    if (!resMasuk.ok || !resKeluar.ok) throw new Error('Google Sheets tidak dapat diakses.');
    const [csvMasuk, csvKeluar] = await Promise.all([resMasuk.text(), resKeluar.text()]);
    const today = new Date().toISOString().slice(0, 10);

    const linesMasuk = csvMasuk.split('\n');
    let idxMasuk = 0;
    for (let i = 0; i < Math.min(10, linesMasuk.length); i++) {
      const line = linesMasuk[i].toLowerCase();
      if (line.includes('nama lengkap') && line.includes('nim')) {
        idxMasuk = i;
        break;
      }
    }
    const cleanCsvMasuk = linesMasuk.slice(idxMasuk).join('\n');
    const recordsMasuk = parse(cleanCsvMasuk, { columns: true, skip_empty_lines: true, relax_column_count: true });
    const headerCells = parse(linesMasuk[idxMasuk] || '', { relax_column_count: true })[0] || [];
    const periodCells = idxMasuk > 0 ? (parse(linesMasuk[idxMasuk - 1] || '', { relax_column_count: true })[0] || []) : [];
    const periodDateByKey = {};
    headerCells.forEach((header, index) => {
      const period = String(header || '').trim();
      const yyyymm = String(periodCells[index] || '').replace(/\D/g, '');
      if (/^(?:M|P)\d+$/i.test(period) && /^\d{6}$/.test(yyyymm)) {
        periodDateByKey[period] = `${yyyymm.slice(0, 4)}-${yyyymm.slice(4, 6)}-01`;
      }
    });

    const linesKeluar = csvKeluar.split('\n');
    let idxKeluar = 0;
    for (let i = 0; i < Math.min(10, linesKeluar.length); i++) {
      const line = linesKeluar[i].toLowerCase();
      if (line.includes('tanggal') && line.includes('keterangan')) {
        idxKeluar = i;
        break;
      }
    }
    const cleanCsvKeluar = linesKeluar.slice(idxKeluar).join('\n');
    const recordsKeluar = parse(cleanCsvKeluar, { columns: true, skip_empty_lines: true, relax_column_count: true });
    const todayIso = today;
    const kasRows = [];

    const summaryRows = recordsMasuk.filter(row => Object.values(row).some(value => /iuran terkumpul\s*\(rp\)/i.test(String(value || ''))));
    const payerCountRow = recordsMasuk.find(row => Object.values(row).some(value => /mahasiswa yang membayar/i.test(String(value || ''))));

    if (summaryRows.length) {
      // Sheet pemasukan ini menyediakan total terkumpul per periode pada baris rekap.
      for (const summaryRow of summaryRows) {
        for (const [period, rawAmount] of Object.entries(summaryRow)) {
          if (!/^(?:M|P)\d+$/i.test(period)) continue;
          const amount = parseInt(String(rawAmount || '').replace(/[^\d]/g, ''), 10) || 0;
          if (amount <= 0) continue;
          const payerCount = parseInt(String(payerCountRow?.[period] || '').replace(/[^\d]/g, ''), 10) || 0;
          const countText = payerCount ? ` (${payerCount} mahasiswa)` : '';
          kasRows.push([periodDateByKey[period] || today, `Iuran kas ${period}${countText}`, 'Pemasukan', amount]);
        }
      }
    } else {
      // Fallback untuk format daftar per mahasiswa yang hanya berisi checkbox.
      for (const row of recordsMasuk) {
        const nama = String(row['Nama Lengkap'] || '').trim();
        if (!nama || nama.toLowerCase().includes('total') || !Number.isFinite(parseInt(row.No, 10))) continue;

        let nominal = parseInt(String(row.Nominal || row['Total Dibayar (Rp)'] || row.nominal || '').replace(/[^\d]/g, ''), 10) || 0;
        if (nominal <= 0) {
          const checkedPeriods = Object.entries(row).filter(([period, value]) =>
            /^(?:M|P)\d+$/i.test(period) && /^(?:TRUE|1|YA|✓|✔|☑)$/i.test(String(value || '').trim())
          ).length;
          nominal = checkedPeriods * 3000;
        }
        if (nominal > 0) kasRows.push([today, `Iuran kas - ${nama}`, 'Pemasukan', nominal]);
      }
    }

    for (const row of recordsKeluar) {
      let nominal = 0;
      const rawNominal = row.Nominal || row['Nominal (Rp)'] || row.nominal || '';
      if (rawNominal) {
        nominal = parseInt(String(rawNominal).replace(/\D/g, ''), 10) || 0;
      }

      let tanggal = row.Tanggal || todayIso;
      if (tanggal && tanggal.includes('/')) {
        const parts = tanggal.split('/');
        if (parts.length === 3) {
          tanggal = `${parts[2]}-${parts[1].padStart(2, '0')}-${parts[0].padStart(2, '0')}`;
        }
      }

      const keterangan = row.Keterangan || row.keterangan || '';
      let jenis = 'Pengeluaran';
      if (/iuran/i.test(keterangan)) {
        jenis = 'Pemasukan';
      }

      if (nominal > 0 && keterangan && !keterangan.toLowerCase().includes('total')) {
        kasRows.push([tanggal, keterangan, jenis.trim(), nominal]);
      }
    }

    if (!kasRows.length) throw new Error('Tidak ada baris transaksi yang valid dari spreadsheet. Data kas lama tetap disimpan.');

    // Ganti data lokal hanya setelah kedua sumber berhasil diambil dan diproses.
    await db.execute('DELETE FROM kas');
    for (const [tanggal, keterangan, jenis, nominal] of kasRows) {
      await db.execute({
        sql: 'INSERT INTO kas (tanggal, keterangan, jenis, nominal) VALUES (?, ?, ?, ?)',
        args: [tanggal, keterangan, jenis, nominal],
      });
    }

    // 4. Pengaman ekstra otomatisasi jenis
    await db.execute("UPDATE kas SET jenis = 'Pemasukan' WHERE keterangan LIKE '%Iuran%' OR LOWER(TRIM(jenis)) = 'pemasukan'");

    // 5. Redirect dengan status sukses
    res.redirect('/admin/kas-list?status=sync_success');

  } catch (error) {
    console.error("Error saat sinkronisasi kas:", error);
    res.redirect('/admin/kas-list?status=sync_error');
  }
});

// POST /admin/mentari - Tambah Sesi E-Learning Mentari
router.post('/mentari', async (req, res) => {
  try {
    const { matkul, pertemuan, status, batas_waktu, link_mentari } = req.body;

    await db.execute({
      sql: `INSERT INTO mentari (matkul, pertemuan, status, batas_waktu, link_mentari) VALUES (?, ?, ?, ?, ?)`,
      args: [
        matkul || '',
        pertemuan || '',
        status || 'Buka',
        batas_waktu || null,
        link_mentari || '',
      ],
    });

    res.redirect('/admin/mentari-list?status=mentari_sukses');
  } catch (error) {
    console.error('Error saat insert mentari:', error);
    res.redirect('/admin/mentari-list?status=gagal');
  }
});

// Alias POST /admin/mentari/add
router.post('/mentari/add', async (req, res) => {
  try {
    const { matkul, pertemuan, status, batas_waktu, link_mentari } = req.body;

    await db.execute({
      sql: `INSERT INTO mentari (matkul, pertemuan, status, batas_waktu, link_mentari) VALUES (?, ?, ?, ?, ?)`,
      args: [
        matkul || '',
        pertemuan || '',
        status || 'Buka',
        batas_waktu || null,
        link_mentari || '',
      ],
    });

    res.redirect('/admin/mentari-list?status=mentari_sukses');
  } catch (error) {
    console.error('Error saat insert mentari:', error);
    res.redirect('/admin/mentari-list?status=gagal');
  }
});

// POST /admin/matkul - Tambah Mata Kuliah Baru
router.post('/matkul', async (req, res) => {
  try {
    const { nama_matkul, sks, hari, dosen, link_materi } = req.body;

    await db.execute({
      sql: `INSERT INTO mata_kuliah (nama_matkul, sks, hari, dosen, link_materi) VALUES (?, ?, ?, ?, ?)`,
      args: [
        nama_matkul || '',
        parseInt(sks, 10) || 0,
        hari || '',
        dosen || '',
        link_materi || '',
      ],
    });

    res.redirect('/admin/matkul-list?status=matkul_sukses');
  } catch (error) {
    console.error('Error saat insert matkul:', error);
    res.redirect('/admin/matkul-list?status=gagal');
  }
});

// Alias POST /admin/matkul/add
router.post('/matkul/add', async (req, res) => {
  try {
    const { nama_matkul, sks, hari, dosen, link_materi } = req.body;

    await db.execute({
      sql: `INSERT INTO mata_kuliah (nama_matkul, sks, hari, dosen, link_materi) VALUES (?, ?, ?, ?, ?)`,
      args: [
        nama_matkul || '',
        parseInt(sks, 10) || 0,
        hari || '',
        dosen || '',
        link_materi || '',
      ],
    });

    res.redirect('/admin/matkul-list?status=matkul_sukses');
  } catch (error) {
    console.error('Error saat insert matkul:', error);
    res.redirect('/admin/matkul-list?status=gagal');
  }
});

// POST /admin/tautan - Tambah Tautan Cepat Baru
router.post('/tautan', async (req, res) => {
  try {
    const { nama_tautan, url, ikon_svg, status, target_matkul } = req.body;

    await db.execute({
      sql: `INSERT INTO tautan_cepat (nama_tautan, url, ikon_svg, status, target_matkul) VALUES (?, ?, ?, ?, ?)`,
      args: [
        nama_tautan || '',
        url || '',
        ikon_svg || '',
        status || 'Aktif',
        target_matkul || 'Global',
      ],
    });

    res.redirect('/admin/tautan-list?status=tautan_sukses');
  } catch (error) {
    console.error('Error saat insert tautan:', error);
    res.redirect('/admin/tautan-list?status=gagal');
  }
});

// Alias POST /admin/tautan/add
router.post('/tautan/add', async (req, res) => {
  try {
    const { nama_tautan, url, ikon_svg, status, target_matkul } = req.body;

    await db.execute({
      sql: `INSERT INTO tautan_cepat (nama_tautan, url, ikon_svg, status, target_matkul) VALUES (?, ?, ?, ?, ?)`,
      args: [
        nama_tautan || '',
        url || '',
        ikon_svg || '',
        status || 'Aktif',
        target_matkul || 'Global',
      ],
    });

    res.redirect('/admin/tautan-list?status=tautan_sukses');
  } catch (error) {
    console.error('Error saat insert tautan:', error);
    res.redirect('/admin/tautan-list?status=gagal');
  }
});

// ============================================================================
// 4. GET /admin/:type/edit/:id - Render Halaman Edit Form (Update Read)
// ============================================================================
router.get('/:type/edit/:id', async (req, res) => {
  try {
    const { type, id } = req.params;

    if (!ALLOWED_TYPES.includes(type)) {
      return res.redirect('/admin?status=invalid_type');
    }

    const tableName = TABLE_MAP[type] || type;
    const [result, matkulRes] = await Promise.all([
      db.execute({
        sql: `SELECT * FROM ${tableName} WHERE id = ?`,
        args: [id],
      }),
      db.execute('SELECT * FROM mata_kuliah ORDER BY nama_matkul ASC')
    ]);

    if (!result.rows || result.rows.length === 0) {
      return res.redirect('/admin?status=not_found');
    }

    const typeTitleMap = {
      tugas: 'Tugas Kuliah',
      kas: 'Transaksi Kas',
      mentari: 'Jadwal Mentari',
      matkul: 'Mata Kuliah',
      tautan: 'Tautan Cepat',
    };

    res.render('pages/admin-edit', {
      title: `Edit ${typeTitleMap[type] || type} - techiesnine Admin`,
      currentPage: 'admin',
      type,
      data: result.rows[0],
      matkul: matkulRes.rows || [],
      mataKuliah: matkulRes.rows || [],
      isAdmin: true,
    });
  } catch (error) {
    console.error('Error saat mengambil data edit:', error);
    res.redirect('/admin?status=gagal');
  }
});

// ============================================================================
// 5. POST /admin/:type/edit/:id - Proses Update Data (Update Execute)
// ============================================================================
router.post('/:type/edit/:id', async (req, res) => {
  try {
    const { type, id } = req.params;

    if (!ALLOWED_TYPES.includes(type)) {
      return res.redirect('/admin?status=invalid_type');
    }

    if (type === 'tugas') {
      const { matkul, tipe, judul, deskripsi, batas_waktu, link_drive, status } = req.body;
      await db.execute({
        sql: `UPDATE tugas SET matkul = ?, tipe = ?, judul = ?, deskripsi = ?, batas_waktu = ?, link_drive = ?, status = ? WHERE id = ?`,
        args: [
          matkul || '',
          tipe || 'Individu',
          judul || '',
          deskripsi || '',
          batas_waktu || null,
          link_drive || '',
          status || 'Aktif',
          id,
        ],
      });
    } else if (type === 'kas') {
      const { tanggal, keterangan, jenis, nominal } = req.body;
      let finalJenis = (jenis && jenis.trim().toLowerCase() === 'pemasukan') || /iuran/i.test(keterangan || '')
        ? 'Pemasukan'
        : 'Pengeluaran';

      await db.execute({
        sql: `UPDATE kas SET tanggal = ?, keterangan = ?, jenis = ?, nominal = ? WHERE id = ?`,
        args: [
          tanggal || new Date().toISOString().split('T')[0],
          keterangan || '',
          finalJenis.trim(),
          parseInt(nominal, 10) || 0,
          id,
        ],
      });
    } else if (type === 'mentari') {
      const { matkul, pertemuan, status, batas_waktu, link_mentari } = req.body;
      await db.execute({
        sql: `UPDATE mentari SET matkul = ?, pertemuan = ?, status = ?, batas_waktu = ?, link_mentari = ? WHERE id = ?`,
        args: [
          matkul || '',
          pertemuan || '',
          status || 'Buka',
          batas_waktu || null,
          link_mentari || '',
          id,
        ],
      });
    } else if (type === 'matkul') {
      const { nama_matkul, sks, hari, dosen, link_materi } = req.body;
      await db.execute({
        sql: `UPDATE mata_kuliah SET nama_matkul = ?, sks = ?, hari = ?, dosen = ?, link_materi = ? WHERE id = ?`,
        args: [
          nama_matkul || '',
          parseInt(sks, 10) || 0,
          hari || '',
          dosen || '',
          link_materi || '',
          id,
        ],
      });
    } else if (type === 'tautan') {
      const { nama_tautan, url, ikon_svg, status, target_matkul } = req.body;
      await db.execute({
        sql: `UPDATE tautan_cepat SET nama_tautan = ?, url = ?, ikon_svg = ?, status = ?, target_matkul = ? WHERE id = ?`,
        args: [
          nama_tautan || '',
          url || '',
          ikon_svg || '',
          status || 'Aktif',
          target_matkul || 'Global',
          id,
        ],
      });
    }

    res.redirect(`/admin/${type}-list?status=${type}_edit_sukses`);
  } catch (error) {
    console.error('Error saat update data:', error);
    res.redirect(`/admin/${req.params.type || 'tugas'}-list?status=gagal`);
  }
});

// ============================================================================
// 6. POST /admin/:type/delete/:id - Hapus Data (Delete Execute)
// ============================================================================
router.post('/:type/delete/:id', async (req, res) => {
  try {
    const { type, id } = req.params;

    if (!ALLOWED_TYPES.includes(type)) {
      return res.redirect('/admin?status=invalid_type');
    }

    const tableName = TABLE_MAP[type] || type;
    await db.execute({
      sql: `DELETE FROM ${tableName} WHERE id = ?`,
      args: [id],
    });

    res.redirect(`/admin/${type}-list?status=${type}_hapus_sukses`);
  } catch (error) {
    console.error('Error saat menghapus data:', error);
    res.redirect(`/admin/${req.params.type || 'tugas'}-list?status=gagal`);
  }
});

module.exports = router;
