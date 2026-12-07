# Política de Privacidade — Cifra

**Última atualização:** 7 de dezembro de 2026

O **Cifra** respeita a sua privacidade. Este aplicativo foi projetado com arquitetura *offline-first* e **sem servidores intermediários ou bancos de dados externos**.

## 1. Dados acessados via Conta Google

Quando você opta por conectar sua Conta Google para sincronizar sua biblioteca entre dispositivos, o Cifra solicita apenas os seguintes escopos OAuth:

- `openid`, `email`, `profile`: utilizados exclusivamente para exibir seu nome e e-mail na interface do aplicativo e identificar a conta conectada.
- `https://www.googleapis.com/auth/drive.file`: permite que o Cifra crie e gerencie **apenas** a pasta `Meu Drive/Cifra` e os arquivos de cifras e setlists criados por você dentro do aplicativo. O Cifra **não** tem acesso a nenhum outro arquivo ou pasta do seu Google Drive.

## 2. Armazenamento e compartilhamento

- Todos os seus dados ficam armazenados localmente no seu dispositivo (IndexedDB / armazenamento local do app) e, quando sincronizados, exclusivamente na pasta `Meu Drive/Cifra` do **seu próprio Google Drive**.
- O Cifra **não** envia, vende, compartilha ou armazena suas cifras, setlists, tokens ou dados pessoais em servidores de terceiros.

## 3. Revogação e exclusão

- Você pode desconectar sua conta a qualquer momento dentro do próprio aplicativo (**Google Drive → Desconectar conta**), mantendo seus arquivos locais intactos.
- Você também pode revogar o acesso do aplicativo a qualquer momento nas configurações da sua Conta Google em [myaccount.google.com/permissions](https://myaccount.google.com/permissions) e excluir a pasta `Meu Drive/Cifra` diretamente no Google Drive.

## 4. Contato

Em caso de dúvidas sobre esta Política de Privacidade, entre em contato pelo e-mail: **danielzivko@gmail.com**.
