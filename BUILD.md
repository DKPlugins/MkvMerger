# Сборка для Windows x64

Для разработки используйте Node.js 24 или 26, npm, системные curl.exe и tar.exe. Проверено на Node.js 26.15.1. Для тестов нужен FFmpeg с libx264 и libmp3lame в PATH. В собранном EXE Node.js и FFmpeg пользователю не нужны.

```powershell
npm ci
npm run prepare-tool
npm test
npm run test:ui
npm start
```

- `npm run prepare-tool` загружает [официальный ZIP MKVToolNix](https://mkvtoolnix.download/windows/releases/104.0/mkvtoolnix-64-bit-104.0.zip) в `build/`, сверяет [SHA-256](https://mkvtoolnix.download/windows/releases/104.0/sha256sums.txt) и извлекает mkvmerge, русскую локализацию и документы с лицензией. Архив кэшируется. Чтобы обновить версию, замените номер и контрольную сумму в `scripts/prepare-tool.cjs` и повторите тесты.
- `npm test` генерирует короткие ролики, аудио и субтитры во временных папках и проверяет результат через mkvmerge. Для теста с другим движком задайте переменную `MKVMERGE` с полным путём к mkvmerge.exe.
- `npm run test:ui` запускает Electron с отдельным профилем. Системный диалог и открытие Проводника заменены проверками путей. Чтобы получить снимки окна, задайте `SCREENSHOTS` с путём к существующей папке.
- `npm run build-portable` подготавливает mkvmerge и создаёт `dist/MKV-M2TS-Merger-Portable.exe`. Сохраните путь и имя для совместимости с ярлыком меню «Пуск». Упаковка без сжатия ускоряет извлечение при запуске за счёт большего размера EXE.
- `npm run build` собирает portable и установщик NSIS без публикации. Подписывание требует отдельного сертификата.

В поставку включены русская и английская локализации Electron. Для mkvmerge используется отдельный исполняемый файл в `resources/mkvtoolnix`. Указанный пользователем путь имеет приоритет. Тестовые файлы, инструменты сборки и исходные ZIP в приложение не входят.
