CREATE TABLE IF NOT EXISTS siparis (id TEXT PRIMARY KEY, sube TEXT NOT NULL, tarih TEXT NOT NULL, saat TEXT, durum TEXT NOT NULL DEFAULT 'bekliyor', teslim_tarihi TEXT, teslim_eden TEXT, ts INTEGER NOT NULL, gec_degisiklik TEXT);
CREATE TABLE IF NOT EXISTS kalem (siparis_id TEXT NOT NULL, urun TEXT NOT NULL, adet INTEGER NOT NULL, fiyat INTEGER, PRIMARY KEY (siparis_id, urun));
CREATE TABLE IF NOT EXISTS fiyat (urun TEXT PRIMARY KEY, kurus INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS hareket (id TEXT PRIMARY KEY, tur TEXT NOT NULL, tarih TEXT NOT NULL, aciklama TEXT, miktar REAL, tutar INTEGER NOT NULL, giren TEXT, olusma INTEGER NOT NULL, silen TEXT);
CREATE INDEX IF NOT EXISTS siparis_durum ON siparis (durum, tarih);
