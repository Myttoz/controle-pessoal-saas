# Mini-app Android — Lançamentos Auto (notificações)

App pessoal (APK sideload, sem Play Store) que lê notificações dos bancos
(XP, Nubank, Mercado Pago) no celular, abre um formulário-popup
(descrição da notificação na OBSERVAÇÃO; descrição, quem paga e demais
campos editáveis) e, ao salvar, envia para a RPC `ingerir_notificacao_auto`
no Supabase, que grava direto na aba **Lançamentos Mensais**.
Instruções de instalação: `~/Documentos/Pessoal/miniapp-instrucoes.txt`.

## Regras para atualizações (NÃO quebrar)

- **Não mudar o applicationId** (`br.com.controlepessoal.auto`) e **manter a
  mesma assinatura** (debug keystore em `~/.android/debug.keystore` desta
  máquina): assim cada APK novo **substitui** o instalado no celular, sem
  gerar segunda instância nem perder o token salvo no app.
- A cada build publicado: **incrementar `versionCode`** em
  `app/build.gradle.kts` (hoje 1) e copiar o APK gerado para
  `miniapp/lancamentos-auto.apk` (versionado neste repo, junto do push do SaaS).
- Toolchain (nesta máquina): JDK 17 + Android SDK 34 + Gradle 8.7 em
  `/tmp/opencode/build`. Build:
  `JAVA_HOME=/tmp/opencode/build/jdk ANDROID_HOME=/tmp/opencode/build/sdk /tmp/opencode/build/gradle-8.7/bin/gradle assembleDebug --no-daemon`

## Versão definitiva (30/12/2026)

- **Pix RECEBIDO é ignorado** (não faz nada): só compras em crédito e
  Pix enviado/pagamentos de Nubank, XP e Mercado Pago entram.
- A aba **Lançamentos Automáticos foi removida** do site; os lançamentos
  automáticos gravam direto em `lancamentos` (aba **Lançamentos Mensais**,
  com todas as funções atuais dela intactas) via RPC
  `ingerir_notificacao_auto` (sql/012). A tabela `lancamentos_auto` dos
  testes permanece no banco, sem uso na interface.
- A descrição vinda da notificação vai para o campo **OBSERVAÇÃO**;
  o campo **Descrição** começa vazio no popup para o usuário preencher.
- A aba **Cartões** permanece como configuração (forma/tipo por banco).
- Formatos conhecidos: XP compra aprovada (print em 29/12/2026) e **Pix do
  Mercado Pago via Gmail** (print em 30/12/2026: título do remetente
  “Mercado Pago”, texto “Seu Pix foi enviado / Seu Pix de R$ X foi enviado /
  data e hora / <destinatário> / CPF mascarado”; valor pode vir sem
  centavos). Nubank: ajustar `Parser.kt` quando chegar o print.
- Carteira do Google/Google Pay é sempre ignorada (duplica a compra).
