# INTERPLAY на iPhone с Windows

Сборку выполняет облачный компьютер macOS в GitHub Actions. Сценарий запускается вручную и сохраняет подписанный IPA на семь дней. Загрузка в App Store Connect выполняется отдельно.

1. В закрытом репозитории разместите содержимое INTERPLAY так, чтобы package.json и .github находились в корне. Для iOS достаточно src, package.json, package-lock.json, .github, src-tauri/{src,icons,capabilities,Cargo.toml,Cargo.lock,build.rs,tauri.conf.json}. Исключите локальный ключ Android и папку gen/android с настройками подписи.
2. В Apple Developer зарегистрируйте App ID com.interplay.player или замените identifier в tauri.conf.json на свой доступный идентификатор. Создайте соответствующее приложение в App Store Connect. Для TestFlight требуется участие в Apple Developer Program.
3. Подготовьте сертификат Apple Distribution с закрытым ключом в формате P12 и подходящий профиль App Store Connect для того же App ID. Если сертификата ещё нет, запрос CSR можно создать через OpenSSL в Windows. Сохраните закрытый ключ локально.

```powershell
openssl req -new -newkey rsa:2048 -keyout distribution.key -out request.csr
# Загрузите request.csr в Apple Developer и скачайте distribution.cer
openssl x509 -inform DER -in distribution.cer -out distribution.pem
openssl pkcs12 -export -inkey distribution.key -in distribution.pem -out distribution.p12
```

4. В Settings → Secrets and variables → Actions создайте секреты репозитория. APPLE_DEVELOPMENT_TEAM содержит Team ID, IOS_CERTIFICATE_PASSWORD содержит пароль экспорта P12. Для IOS_CERTIFICATE и IOS_MOBILE_PROVISION скопируйте значения по очереди из PowerShell.

```powershell
[Convert]::ToBase64String([IO.File]::ReadAllBytes((Resolve-Path .\distribution.p12).Path)) | Set-Clipboard
# Вставьте в IOS_CERTIFICATE, затем скопируйте профиль
[Convert]::ToBase64String([IO.File]::ReadAllBytes((Resolve-Path .\app.mobileprovision).Path)) | Set-Clipboard
```

5. В Actions → INTERPLAY iPhone → Run workflow запустите сборку из доверенной ветки. Скачайте INTERPLAY-iOS. Для тестирования на телефоне передайте IPA через Transporter на облачном Mac или настроенный сервис загрузки App Store Connect, дождитесь обработки и добавьте тестировщика в TestFlight. IPA с этой подписью напрямую из файлов iPhone не устанавливается.

[Подпись Tauri](https://v2.tauri.app/distribute/sign/ios/) · [Загрузка сборки Apple](https://developer.apple.com/help/app-store-connect/manage-builds/upload-builds/) · [TestFlight](https://developer.apple.com/testflight/)
