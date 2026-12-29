package br.com.controlepessoal.auto

/** Configuração do mini-app. A chave anon/publishable é pública por design
 *  (a mesma do site; a proteção é o RLS + token pessoal hasheado). */
object Config {
    const val SUPABASE_URL = "https://srojhhwpwfjbotuphoxq.supabase.co"
    const val ANON_KEY = "sb_publishable_kcVOc7NhsDkX2Z09f-QR8A_nVrG4Yty"

    // IDs dos cadastros da aba Cartões (para a RPC resolver forma/tipo padrão)
    const val CARTAO_NUBANK_PIX = "ab0dcbc6-fdac-4624-b219-b35ad4cf8d3e"
    const val CARTAO_NUBANK_CREDITO = "39949fa9-1ab8-43fd-b28b-a27e7883e960"
    const val CARTAO_XP_CREDITO = "fc008406-bb11-4403-9a97-ec1fdfd16082"
    const val CARTAO_MP_PIX = "63c9479f-f6ed-4338-9406-6b1810480288"
    const val CARTAO_MP_CREDITO = "2cb3873f-df12-46dd-b2d7-1012dee6596e"

    val CATEGORIAS = listOf(
        "Alimentação", "Assinaturas", "Compra Conjunta", "Compra Pessoal",
        "Contas fixas", "Cuidados", "Doação", "Estudos", "Lazer",
        "Mercado", "Moradia", "Outros", "Pix/Saldo", "Saúde",
        "Transporte", "Veículos", "Viagem", "Vícios"
    )
    val FORMAS = listOf("BB", "Boleto", "Dinheiro", "Folha PGT", "Livia PG", "MP", "MPC", "NU", "Pix", "XP")
    val TIPOS = listOf("Boleto", "Fatura futura", "Folha de pagamento", "PIX")
    val QUEM = listOf("Eu", "Dividido 50/50", "Livia")
}
