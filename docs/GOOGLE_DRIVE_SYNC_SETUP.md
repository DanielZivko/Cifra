# Guia Rápido (5 min) — Ativar Login Google OAuth + `Meu Drive/Cifra`

Este guia configura **1 único projeto 100% gratuito** no Google Cloud Console para sincronizar o Cifra em **macOS, Windows, iOS e Android** sem banco externo e sem manutenção recorrente.

---

## Passo 1 — Criar projeto gratuito e ativar Google Drive API
1. Acesse [console.cloud.google.com](https://console.cloud.google.com/) e crie um projeto chamado **Cifra**.
2. No menu lateral: **APIs e Serviços → Biblioteca** → pesquise **Google Drive API** → clique em **Ativar**.

## Passo 2 — Configurar a Tela de Consentimento OAuth (em Produção, sem expiração)
1. Vá em **Google Auth Platform → Público-alvo (Audience)** (ou *Tela de permissão OAuth*):
   - Tipo de usuário: **Externo**.
   - Nome do app: **Cifra** · E-mail de suporte: seu Gmail.
2. Em **Escopos (Data Access)**, adicione **apenas** estes escopos não-sensíveis:
   - `openid`
   - `email`
   - `profile`
   - `https://www.googleapis.com/auth/drive.file`
   *(Como `drive.file` é não-sensível, NÃO exige auditoria paga CASA!)*
3. Clique em **Publicar aplicativo (Publish App)** para sair do modo *Teste* e ir para **Produção**:
   - Isso garante que o login **nunca expire a cada 7 dias**.
   - Para até ~100 usuários (você e amigos/banda), não precisa pagar nem submeter verificação imediata — no 1º login o Google mostra *"Este app não foi verificado"* e basta clicar em **Avançado → Continuar para Cifra**.

## Passo 3 — Criar os Client IDs nativos
Vá em **Google Auth Platform → Clientes (Clients) → Criar cliente**:

1. **Desktop (usado no macOS e Windows)**:
   - Tipo: **App para computador (Desktop app)**
   - Nome: `Cifra Desktop`
   - Copie o **Client ID** e o **Client Secret**.

2. **iOS** *(opcional se usar iPhone/iPad)*:
   - Tipo: **iOS**
   - ID do pacote (Bundle ID): `com.danielzivko.cifra`
   - Copie o **Client ID** (não tem Client Secret — PKCE puro).
   - No `ios/App/App/Info.plist`, adicione `CFBundleURLTypes` com o esquema reverso (`com.googleusercontent.apps.<SEU_IOS_ID_SEM_SUFIXO>`).

3. **Android** *(opcional se usar celular/tablet Android)*:
   - Tipo: **Android**
   - Nome do pacote: `com.danielzivko.cifra`
   - Impressão digital SHA-1 do keystore de build (`keytool -list -v -keystore ~/.android/debug.keystore`).
   - Copie o **Client ID** (PKCE puro).
   - Instale `@capacitor/browser` e `@capacitor/app` e registre o `<intent-filter>` com `android:scheme="com.googleusercontent.apps.<SEU_ANDROID_ID_SEM_SUFIXO>"` em `android/app/src/main/AndroidManifest.xml`.

## Passo 4 — Colocar as credenciais no Cifra
Você tem duas opções:
- **Direto no app (sem recompilar)**: clique no botão **Google Drive** no topo do Cifra, cole o **Desktop Client ID** e **Desktop Client Secret** e clique em **Salvar e Entrar com Google**.
- **Embutido no build (para distribuir para a banda)**: copie `.env.example` para `.env.local`, preencha as variáveis `VITE_GOOGLE_*` e rode `npm run build:mac` / `npm run build:win` / `npm run cap:sync`.
