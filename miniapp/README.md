# Mini-app Android — Lançamentos Auto (notificações)

App pessoal (APK sideload, sem Play Store) que lê notificações dos bancos
(XP, Nubank, Mercado Pago) no celular, abre um formulário-popup
(descrição pré-preenchida; quem paga e observação editáveis) e, ao salvar,
envia para a RPC `ingerir_notificacao_auto` no Supabase. As linhas caem na
aba **Lançamentos Automáticos** (teste, independente das outras abas).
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

## Notas para a versão DEFINITIVA (quando aprovada)

- **Pix RECEBIDO será ignorado** (não fará nada): só compras em crédito e
  Pix enviado/pagamentos de Nubank, XP e Mercado Pago. Hoje o parser
  genérico ainda aceita recebido — remover na definitiva.
- A aba **Lançamentos Automáticos sai**; os lançamentos automáticos passam
  a ir para a aba **Lançamentos Mensais** mantendo todas as funções atuais
  dela (só acrescenta a origem via app). A RPC precisará gravar em
  `lancamentos` (hoje grava em `lancamentos_auto`).
- A aba **Cartões** permanece como configuração (forma/tipo por banco).
- Formatos conhecidos: XP compra aprovada (print em 29/12/2026). Nubank e
  Mercado Pago: ajustar `Parser.kt` quando chegarem os prints.
- Carteira do Google/Google Pay é sempre ignorada (duplica a compra).
