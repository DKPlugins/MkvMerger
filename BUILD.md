# Сборка для Windows x64

Для разработки используйте Node.js 24 или 26, npm, системные curl.exe и tar.exe. Проверено на Node.js 26.15.1. Тесты и приложение используют программы из одних и тех же архивов. Устанавливать их в PATH не нужно.

```powershell
npm ci
npm run prepare-tool
npm test
npm run test:ui
npm start
```

- `npm run prepare-tool` загружает [MKVToolNix 104.0](https://mkvtoolnix.download/windows/releases/104.0/) и [FFmpeg 9.1 Essentials](https://github.com/GyanD/codexffmpeg/releases/tag/9.1) в `build/`. Перед извлечением сверяет SHA-256 каждого ZIP с закреплёнными значениями из [списка MKVToolNix](https://mkvtoolnix.download/windows/releases/104.0/sha256sums.txt) и поля `digest` [архива GyanD](https://api.github.com/repos/GyanD/codexffmpeg/releases/tags/9.1). Архивы кэшируются. Для обновления замените версию и контрольную сумму в `scripts/prepare-tool.cjs`, затем повторите тесты.
- `npm test` генерирует короткие ролики, аудио и субтитры во временных папках, собирает MKV обоими способами и проверяет результат через mkvmerge. Для теста с другой версией mkvmerge задайте переменную `MKVMERGE` с полным путём к mkvmerge.exe.
- `npm run test:ui` запускает Electron с отдельным профилем. Системный диалог и открытие Проводника заменены проверками путей. Чтобы получить снимки окна, задайте `SCREENSHOTS` с путём к существующей папке.
- `npm run build-portable` подготавливает все четыре программы и создаёт `dist/MKV-M2TS-Merger-Portable.exe`. Сохраните путь и имя для совместимости с ярлыком меню «Пуск». Упаковка без сжатия ускоряет извлечение при запуске за счёт большего размера EXE.
- `npm run build` собирает portable и установщик NSIS без публикации. Подписывание требует отдельного сертификата.

В поставку включены русская и английская локализации Electron, mkvmerge и mkvpropedit в `resources/mkvtoolnix`, ffmpeg и ffprobe в `resources/ffmpeg/bin`, а также документы с лицензиями. Указанные пользователем пути к mkvmerge и FFmpeg имеют приоритет. Тестовые файлы и исходные ZIP в приложение не входят.
