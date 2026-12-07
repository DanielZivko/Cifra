# Cifra

Editor e visualizador ultra-rápido de cifras estilo iReal Pro para **macOS, Windows, Android e iOS** — com página 9:16 otimizada para leitura em palco e celular, escrita rítmica estilo tablatura, detecção inteligente de campo harmônico e forma (`D.S.`, `D.C.`, retornellos, casas), áudio sincronizado (MP3 local e YouTube em cache), exportação vetorial 1:1 em PDF, MusicXML e pacotes `.cifra`.

## Downloads

Baixe a versão mais recente para o seu sistema em [**Releases**](https://github.com/DanielZivko/Cifra/releases/latest) ou clique no botão discreto de atualização dentro do próprio app:

- **macOS**: `Cifra-macOS.zip`
- **Windows**: `Cifra-Windows-Setup.exe` / `Cifra-Windows.msi`
- **Android**: `Cifra-Android.apk`
- **iOS**: `Cifra-iOS.ipa` (ou compile via Xcode abrindo `ios/App/App.xcodeproj`)

## Desenvolvimento & Build Local

```bash
npm install
npm run dev        # Servidor web local (Vite)
npm test           # Testes automatizados (Vitest)
npm run typecheck  # Verificação TypeScript
npm run build:mac  # Compila e instala /Applications/Cifra.app no macOS
npm run build:win  # Compila instalador Windows (.exe / .msi via Tauri)
npm run build:android  # Compila APK Android (Capacitor + Gradle)
npm run build:ios      # Sincroniza projeto Xcode iOS (Capacitor SPM)
```
