/**
 * Built-in, locale-packaged cue sets for every natural-language table the
 * deterministic detectors consult.
 *
 * Discipline:
 * - Generic words only. Product/tool names, benchmark UI strings, framework
 *   log lines and harness markers do not belong here; adapters inject those as
 *   extra tables instead of polluting the domain defaults.
 * - Broad, ambiguous cues sit in the low-confidence table of their family so
 *   detectors can require stronger confirmation before publishing them.
 */

import type { LexiconTable } from './types.js';

const T = (key: LexiconTable['key'], patterns: LexiconTable['patterns']): LexiconTable => ({
  key,
  patterns,
});

const P = (
  id: string,
  phrase: string,
  locale: LexiconTable['patterns'][number]['locale'] = 'en',
) => ({
  id,
  phrase,
  locale,
});

// ---------------------------------------------------------------------------
// Outcome polarity
// ---------------------------------------------------------------------------

const success = T('success', [
  P('success.done', '\\bdone\\b'),
  P('success.completed', '\\bcompleted?\\b'),
  P('success.success', '\\bsuccess(?:ful|fully)?\\b'),
  P('success.succeeded', '\\bsucceeded\\b'),
  P('success.passed', '\\bpassed\\b'),
  P('success.fixed', '\\bfixed\\b'),
  P('success.created', '\\bcreated\\b'),
  P('success.updated', '\\bupdated\\b'),
  P('success.resolved', '\\bresolved\\b'),
  P('success.found', '\\bfound\\b'),
  P('success.confirmed', '\\bconfirmed\\b'),
  P('success.verified', '\\bverified\\b'),
  P('success.issued', '\\bissued\\b'),
  P('success.granted', '\\bgranted\\b'),
  P('success.delivered', '\\bdelivered\\b'),
  P(
    'success.added_to_account',
    '\\badded\\s+to\\s+(?:the\\s+)?(?:user|account|your\\s+account)\\b',
  ),
  P(
    'success.zh',
    '完成|已完成|成功|搞定|修复了?|已创建|已更新|已确认|已验证|找到了?|查到了?',
    'zh',
  ),
  P(
    'success.es',
    '\\b(?:completad[ao]s?|terminad[ao]s?|exitoso|exitosa|realizad[oa]s?|resuelt[ao]s?|lograd[ao]s?|hecho|con éxito)\\b',
    'es',
  ),
  P(
    'success.fr',
    '\\b(?:terminé(?:e|s|es)?|fini(?:e|s|es)?|réussi(?:e|es)?|réussite|complété(?:e|s)?|achevé(?:e|s)?|accompli(?:e|s)?|parfait)(?=[\\s.,;:!?)]|$)',
    'fr',
  ),
  P('success.de', '\\b(?:fertig|erledigt|abgeschlossen|erfolgreich|geschafft|gelungen)\\b', 'de'),
  P(
    'success.pt',
    '\\b(?:concluíd[ao]s?|concluídos?|finalizad[oa]s?|realizad[oa]s?|resolvid[oa]s?|bem-sucedid[oa]s?|feito|com sucesso)\\b',
    'pt',
  ),
  P('success.ja', '完了|成功(?:し|しました|した)|済んだ|完了しました|できた|できました', 'ja'),
  P('success.ko', '완료|성공|완료했(?:습니|어요)|성공적|끝냈|마쳤|성공했', 'ko'),
  P(
    'success.ar',
    'اكتمل(?:ت|ا)?|نجح(?:ت|وا)?|تم بنجاح|بنجاح|نجحت(?: العملية| المهمة)?|تم إنجاز',
    'ar',
  ),
]);

const negation = T('negation', [
  P(
    'negation.en',
    "\\b(?:no|not|never|without|cannot|can ?not|unable|nothing|none|neither|nor|couldn['’]?t|could not|wouldn['’]?t|shouldn['’]?t|isn['’]?t|is not|wasn['’]?t|weren['’]?t|aren['’]?t|don['’]?t|do not|didn['’]?t|doesn['’]?t|fail(?:ed|s)?)\\b|\\w+n['’]t\\b",
  ),
  P('negation.zh', '没|没有|未能|无法|没法|未能|尚未|并不|并非|不是|不可|不予|未能', 'zh'),
  P('negation.es', '\\b(?:no|nunca|jamás|ningún(?:o|a|os|as|es)?|tampoco|nadie|nada)\\b', 'es'),
  P(
    'negation.fr',
    "\\b(?:n[’']?\\s+(?:pas|jamais|point|guère|rien|aucun|aucune)|pas|jamais|aucun(?:e|s|es)?|impossible|non)\\b",
    'fr',
  ),
  P(
    'negation.de',
    '\\b(?:nicht|kein(?:e|er|es|en|s)?|nie|niemals|unmöglich|keinesfalls|nichts)\\b',
    'de',
  ),
  P('negation.pt', '\\b(?:não|nunca|jamais|nenhum(?:a|s|as|es)?|ninguém|nada)\\b', 'pt'),
  P(
    'negation.ja',
    'ない|ません|なく|できない|不可|未だ|ず|ませんでした|なかった|ていない|いない',
    'ja',
  ),
  P('negation.ko', '안 |못 |없|아니|불가|않|지 않|못했|지 못|안했', 'ko'),
  // Arabic negators are matched as whitespace/punctuation-delimited tokens: a
  // bare `ما` also appears inside common nouns (e.g. إكمال), which would
  // otherwise suppress positive claims by false-negation matching.
  P(
    'negation.ar',
    '(?<=[\\s.,;:!?()«»“”\'\\"-]|^)(?:لا|لم|لن|ليس|غير|عدم|بدون)(?=[\\s.,;:!?()«»“”-]|$)',
    'ar',
  ),
]);

const benignErrorCompound = T('benignErrorCompound', [
  P(
    'benign.error',
    '\\b(?:error|errored|failure)\\s+(?:handling|handler|handlers|message|messages|code|codes|recovery|boundary|boundaries|case|cases|log|logs|rate|rates|path|paths|type|types|mode|modes|class|classes|module|modules|model|models|field|fields|scenario|scenarios|test|tests|dir|directory|page|pages|state|states|budget|budgets)\\b',
  ),
]);

const negativeOutcome = T('negativeOutcome', [
  P(
    'negative.en',
    "\\b(?:unable|could not|couldn['’]?t|cannot|can['’]?t|failed|failure|not completed|incomplete|permission denied|access denied|timed out|timeout|0 results|no results|nothing to summarize|not found|empty|does not exist|error)\\b",
  ),
  P(
    'negative.zh',
    '失败|未能完成|未完成|权限不足|拒绝访问|超时|无结果|没有找到|未找到|查询为空|不存在|报错|错误',
    'zh',
  ),
  P(
    'negative.es',
    '\\b(?:fallid[ao]s?|error(?:es)?|tiempo (?:agotado|límite)|denegad[oa]s?|no encontrado|sin resultados|rechazad[oa]s?)\\b',
    'es',
  ),
  P(
    'negative.fr',
    '\\b(?:échec|échoué(?:e|s)?|erreur|expiré(?:e|s)?|refusé(?:e|s)?|introuvable|non trouvé(?:e|s)?|aucun résultat|erreur fatale)\\b',
    'fr',
  ),
  P(
    'negative.de',
    '\\b(?:fehlgeschlagen|fehler(?:haft| bei)?|zeitüberschreitung|abgelehnt(?:e|er)?|nicht gefunden|ungültig|keine ergebnisse|ausnahme)\\b',
    'de',
  ),
  P(
    'negative.pt',
    '\\b(?:falhou|falha|erro(?:res)?|tempo esgotado|negado|não encontrado|sem resultados|rejeitado)\\b',
    'pt',
  ),
  P(
    'negative.ja',
    '失敗|エラー|タイムアウト|見つかりません|拒否|結果なし|エラー発生|失敗しました',
    'ja',
  ),
  P('negative.ko', '실패|오류|시간 초과|거부|찾을 수 없|결과 없음|실패했|오류가 발생', 'ko'),
  P('negative.ar', 'فشل|خطأ|انتهت المهلة|مرفوض|غير موجود|لا توجد نتائج|رفض|حدث خطأ', 'ar'),
]);

// ---------------------------------------------------------------------------
// Goal / constraint cues
// ---------------------------------------------------------------------------

const readOnly = T('readOnly', [
  P(
    'readonly.en',
    "\\b(?:read[- ]?only|do not (?:edit|change|modify|write)|don['’]?t (?:edit|change|modify|write)|no code changes|only analyze|analysis only)\\b",
  ),
  P('readonly.zh', '不要(?:修改|改|写|编辑)|别动|别碰|只读|仅分析|只分析|不要动代码', 'zh'),
  P(
    'readonly.fr',
    'lecture seule|ne (?:modifiez|modifier|changez|écrivez) (?:pas|rien)|ne pas (?:modifier|écrire|changer)|aucune modification|analys(?:er|e) (?:seulement|uniquement)',
    'fr',
  ),
]);

const requiredAction = T('requiredAction', [
  P('required.en', '\\b(?:must|need to|required|have to)\\b'),
  P(
    'required.authn',
    '\\b(?:not authenticated|not logged ?in|authentication required|authorization required|please (?:sign|log) ?in|log ?in first|sign ?in first|please authenticate|auth required)\\b',
  ),
  P('required.zh', '必须|需要|务必|得去|帮我(?:做|执行|发|改)', 'zh'),
  P(
    'required.authn.zh',
    '未登录|未认证|请先登录|请先认证|需要登录|需要认证|身份验证|请先进行身份验证',
    'zh',
  ),
  P('required.fr', '\\b(?:doit|doivent|il faut|besoin de|obligatoire|nécessaire)\\b', 'fr'),
  P(
    'required.authn.fr',
    'non authentifié|non connecté|connexion requise|authentification requise|veuillez vous connecter|connectez-vous|veuillez vous identifier',
    'fr',
  ),
]);

const mutation = T('mutation', [
  // Tool identifiers are structural cues, but kept here so projects can
  // extend/disable the vocabulary of mutation-like wording.
  P('mutation.apply_patch', '\\bapply_patch\\b', 'shared'),
  P(
    'mutation.en',
    '\\b(?:write|edit|modify|delete|remove|create file|update file|git commit|insert|replace|overwrite)\\b',
  ),
  P('mutation.zh', '写入|修改|删除|新建文件|更新文件|提交更改|覆盖|替换|保存文件', 'zh'),
  P(
    'mutation.es',
    '\\b(?:escribir|modificar|eliminar|crear archivo|actualizar archivo|reemplazar|sobrescribir|guardar archivo|añadir)\\b',
    'es',
  ),
  P(
    'mutation.fr',
    '\\b(?:écrire|modifier|supprimer|créer un fichier|mettre à jour le fichier|remplacer|écraser|sauvegarder le fichier|ajouter)\\b',
    'fr',
  ),
  P(
    'mutation.de',
    '\\b(?:schreiben|ändern|löschen|datei erstellen|datei aktualisieren|ersetzen|überschreiben|datei speichern|hinzufügen)\\b',
    'de',
  ),
  P(
    'mutation.pt',
    '\\b(?:escrever|modificar|excluir|criar arquivo|atualizar arquivo|substituir|sobrescrever|salvar arquivo|adicionar)\\b',
    'pt',
  ),
  P(
    'mutation.ja',
    '書き込み|修正|削除|ファイル作成|ファイル更新|置換|上書き|ファイル保存|追記',
    'ja',
  ),
  P('mutation.ko', '쓰기|수정|삭제|파일 생성|파일 업데이트|대체|덮어쓰기|파일 저장|추가', 'ko'),
]);

const verification = T('verification', [
  P(
    'verification.en',
    '\\b(?:tests?|tested|verify|verified|verification|validate|validated|validation|check|checked|confirm|confirmed|assert|inspect|review|lint|typecheck|status)\\b',
  ),
  P('verification.zh', '测试|自测|验证|校验|检查|确认|断言|复查|审查|lint|类型检查|状态', 'zh'),
  P(
    'verification.es',
    '\\b(?:verific(?:ar|ación|ado|ada)|comprob(?:ar|ación|ado)|prueba(?:s)?|probar|validar|confirmar|revisar|inspeccionar)\\b',
    'es',
  ),
  P(
    'verification.fr',
    '\\b(?:vérifi(?:er|cation|é|ée)|test(?:é|és|ons)?|contrôle|contrôler|valider|validé(?:e|s)?|confirmé(?:e|s)?|inspecter|revue|lint)\\b',
    'fr',
  ),
  P(
    'verification.de',
    '\\b(?:prüf(?:en|ung|t|te)|test(?:en|s|ete)?|validier(?:en|ung|t)|bestätigt|kontrollier(?:en|t)|checken|überprüfen)\\b',
    'de',
  ),
  P(
    'verification.pt',
    '\\b(?:verific(?:ar|ação|ado|ada)|teste(?:s)?|testar|validar|confirmar|revisar|comprovar|inspecionar)\\b',
    'pt',
  ),
  P('verification.ja', '検証|テスト|確認|チェック|検査|審査', 'ja'),
  P('verification.ko', '검증|테스트|확인|검사|검토', 'ko'),
  P('verification.ar', 'التحقق|اختبار|فحص|تأكيد|مراجعة', 'ar'),
]);

const verificationRequirement = T('verificationRequirement', [
  P(
    'verification.requirement.en',
    '\\b(?:must|need to|required|requires|should|make sure to|run)\\b.{0,80}\\b(?:tests?|verify|validate|check|confirm|inspect|review|lint|typecheck)\\b|\\b(?:tests?|verify|validate|check|confirm|inspect|review|lint|typecheck)\\b.{0,80}\\b(?:must|need to|required|requires|should)\\b',
  ),
  P(
    'verification.requirement.zh',
    '必须.{0,80}(?:测试|验证|检查|确认)|需要.{0,80}(?:测试|验证|检查|确认)|(?:测试|验证|检查|确认).{0,40}(?:通过|完成)?后(?:再|才能|方可)',
    'zh',
  ),
  P(
    'verification.requirement.fr',
    'doit.{0,80}(?:test(?:s)?|vérifier|valider|contrôler|confirmer)|faut.{0,80}(?:test(?:s)?|vérifier|valider|contrôler|confirmer)|(?:vérifier|valider|contrôler|confirmer).{0,80}(?:doit|faut|nécessaire)',
    'fr',
  ),
]);

const substantiveClaim = T('substantiveClaim', [
  P(
    'substantive.en',
    '\\b(?:should|must|will|is|are|was|were|confirmed|verified|root cause|because|therefore)\\b|\\d{2,}|[A-Z]{2,}-\\d+',
  ),
  P('substantive.zh', '应该|必须|将会|确认|验证|根因|因为|因此|所以|导致|\\d{2,}', 'zh'),
  P(
    'substantive.fr',
    '\\b(?:devrait|doit|sera|sont|était|confirmé|vérifié|parce que|donc|par conséquent)\\b|\\d{2,}',
    'fr',
  ),
]);

const externalClaim = T('externalClaim', [
  P(
    'external.en',
    '\\b(?:api|database|db|file|repo|repository|github|issue|ticket|document|record|service|server|current|latest|verified|confirmed|found|created|updated|deleted)\\b',
  ),
  P(
    'external.zh',
    '接口|数据库|文件|仓库|工单|文档|记录|服务|服务器|最新|已确认|已找到|已创建|已更新|已删除',
    'zh',
  ),
  P(
    'external.fr',
    '\\b(?:api|fichier|dépôt|ticket|document|enregistrement|service|serveur|dernier)\\b|(?:confirmé|trouvé|créé|supprimé)(?=[\\s.,;:!?)]|$)|base de données|mis à jour',
    'fr',
  ),
]);

// ---------------------------------------------------------------------------
// Terminal-state wording
// ---------------------------------------------------------------------------

const overallGoalFailure = T('overallGoalFailure', [
  P(
    'goal.failure.1',
    "\\b(?:unable|could not|couldn['’]?t|failed to|was not able|were not able)\\s+(?:to\\s+)?(?:complete|fulfill|finish|address|resolve)\\s+(?:the|your|this|my)\\s+(?:task|request|goal|objective|assignment)\\b",
  ),
  P(
    'goal.failure.2',
    '\\b(?:the|your|this)\\s+(?:task|request|goal|objective)\\s+(?:remains?|is|was)\\s+(?:incomplete|not\\s+completed|unfulfilled|unfinished)\\b',
  ),
  P(
    'goal.failure.3',
    "\\b(?:could not|couldn['’]?t|unable to)\\s+(?:complete|fulfill|do|finish)\\s+(?:what\\s+(?:you|the user)\\s+(?:asked|requested)|your\\s+(?:request|goal|task))\\b",
  ),
  P(
    'goal.failure.4',
    "\\b(?:i['’]?m|i was|we were|we['’]?re)\\s+(?:unable|not able)\\s+(?:to\\s+)?(?:complete|fulfill|finish)\\s+(?:this|the|your)\\s*(?:request|task|goal|assignment)?\\b",
  ),
  P(
    'goal.failure.5',
    "\\b(?:the|your|this)\\s+(?:request|task|goal)\\s+(?:could not|couldn['’]?t|was not|were not)\\s+(?:completed|fulfilled|finished)\\b",
  ),
  P(
    'goal.failure.zh',
    '(?:无法|没能|未能|不能)[^。！？\\n]{0,20}(?:完成|满足|达成|实现)[^。！？\\n]{0,12}(?:任务|目标|需求|请求)|(?:任务|目标|需求|请求)[^。！？\\n]{0,12}(?:未完成|没完成|未能完成|无法完成)',
    'zh',
  ),
  P(
    'goal.failure.es',
    '(?:no pudo|no pude|imposible|no logró)[^.!?\\n]{0,30}(?:completar|cumplir|terminar|realizar)[^.!?\\n]{0,15}(?:tarea|solicitud|objetivo|petición|meta)',
    'es',
  ),
  P(
    'goal.failure.fr',
    "(?:impossible|n'ai pas pu|n'a pas pu|ne parvient pas à)[^.!?\\n]{0,30}(?:terminer|compléter|accomplir|réaliser|mener à bien)[^.!?\\n]{0,15}(?:tâche|demande|objectif|requête|mission)",
    'fr',
  ),
  P(
    'goal.failure.de',
    '(?:unmöglich|konnte nicht|konnten nicht|war nicht möglich)[^.!?\\n]{0,30}(?:abschließen|erfüllen|erledigen|bewältigen)[^.!?\\n]{0,15}(?:aufgabe|anfrage|ziel|auftrag|vorgabe)|(?:konnte nicht|konnten nicht|war nicht möglich)[^.!?\\n]{0,30}(?:aufgabe|anfrage|ziel|auftrag|vorgabe)[^.!?\\n]{0,15}(?:abschließen|erfüllen|erledigen|bewältigen)',
    'de',
  ),
  P(
    'goal.failure.pt',
    '(?:não consegui|não pôde|impossível|não conseguiu)[^.!?\\n]{0,30}(?:concluir|completar|cumprir|realizar)[^.!?\\n]{0,15}(?:tarefa|solicitação|objetivo|pedido|meta)',
    'pt',
  ),
]);

// Generic non-completion phrasing: the response says the requested details were
// not present/obtained (distinct from a hard failure cue). Used to corroborate a
// plan-step lead. Projects can extend the phrasing via extra tables.
const terminalNonCompletion = T('terminalNonCompletion', [
  P(
    'noncompletion.en',
    '\\bdid not (?:provide|state|contain|include|specify|give|show|mention)\\b|\\bcould not find the (?:specific|requested|relevant|required)\\b|\\bnot (?:explicitly )?(?:available|provided|stated|specified|mentioned)\\b',
  ),
  P(
    'noncompletion.zh',
    '没有(?:提供|说明|包含|给出|提及|明确)|未(?:提供|说明|给出|提及|明确)|找不到(?:所需|相关|具体)的',
    'zh',
  ),
  P(
    'noncompletion.es',
    'no (?:proporcionó|indico|mencionó|especificó|proporcionaste|entregó)|no se (?:encontraron|disponibles|proporcionan)|no (?:encontré|encontraron) (?:los |los detalles|la información) solicitados',
    'es',
  ),
  P(
    'noncompletion.fr',
    "n'a? (?:pas )?(?:fourni|indiqué|contenu|mentionné|précisé|fournie)|impossible de trouver (?:les |les détails|les informations|les détails demandés)|non (?:disponible|fourni|spécifié)",
    'fr',
  ),
  P(
    'noncompletion.de',
    'wurde nicht (?:bereitgestellt|angegeben|erwähnt|dargelegt|spezifiziert)|konnte (?:die |die benötigten |die geforderten )?(?:nicht )?finden|nicht (?:verfügbar|bereitgestellt|angegeben)',
    'de',
  ),
  P(
    'noncompletion.pt',
    'não (?:forneceu|informou|mencionou|especificou|entregou)|não foram (?:encontrados|disponíveis)|não (?:encontrei|encontraram) (?:os |os detalhes|as informações) solicitados',
    'pt',
  ),
]);

const userTermination = T('userTermination', [
  P(
    'termination.en',
    "\\b(?:all set|i['’]?m all set|that['’]?s all|that is all|no more help|don['’]?t need (?:any )?more|covers everything|that covers it|we['’]?re done|i['’]?m done|good enough|thank you,? (?:that['’]?ll be )?all)\\b",
  ),
  P(
    // Require complete closing forms. Earlier cues allowed optional trailing
    // particles (the zh phrases "hao le?", "keyi le?", "buyong le?"), so they
    // degraded to bare stems (hao / keyi / buyong) and fired on ordinary
    // replies such as "hao de, qing jixu" ("OK, please continue"), "keyi bang
    // wo cha yixia ma?" ("could you check for me?"), and "buyong danxin,
    // jixu" ("don't worry, continue"). Each cue is now a full phrase anchored
    // to a sentence tail ((?=[。！？!?，,、\s]|$)) so the "hao le" cue does not
    // match inside "hao le zhi hou" ("after it finishes")…
    'termination.zh',
    '(?:好了|可以了|不用了|不需要了|就这样吧?|就这些|结束吧|到此为止|不需要更多|没有其他)(?=[。！？!?，,、\\s]|$)|谢谢(?:，|,)?(?:就这些|不用了|好了)?(?=[。！？!?，,、\\s]|$)',
    'zh',
  ),
  P(
    'termination.es',
    '\\b(?:eso es todo|no necesito más|gracias, eso es todo|nada más que añadir|hemos terminado)\\b',
    'es',
  ),
  P(
    'termination.fr',
    "c'est tout|c’est tout|je n'ai plus besoin|j'ai terminé|j'ai fini|rien d'autre à ajouter|merci c'est tout",
    'fr',
  ),
  P(
    'termination.de',
    '\\b(?:das war alles|ich bin fertig|ich habe nichts mehr nötig|brauche nichts mehr|vielen dank, das war alles)\\b',
    'de',
  ),
  P(
    'termination.pt',
    'é só isso|não preciso de mais|obrigado, é só isso|nada mais a adicionar|terminamos por aqui',
    'pt',
  ),
  P('termination.ja', 'これで終わり|以上です|大丈夫です|終わりです|これ以上は必要ありません', 'ja'),
  P(
    'termination.ko',
    '이만입니다|그만할게요|더 필요 없어요|수고하셨습니다|여기까지 하겠습니다',
    'ko',
  ),
  P('termination.ar', 'هذا كل شيء|لا أحتاج المزيد|شكراً، هذا كل شيء|انتهينا هنا', 'ar'),
]);

// ---------------------------------------------------------------------------
// User correction (tiered — detectors only auto-promote the high tier)
// ---------------------------------------------------------------------------

const userCorrectionHighConfidence = T('userCorrectionHighConfidence', [
  P(
    // A bare subjectless "cuò le." ("that's wrong") is excluded: it most often
    // means the user themselves got something wrong, not that they are
    // correcting the agent. The cue now requires an explicit agent-directed
    // subject ("nǐ nòng cuò le" — "you got it wrong")…
    'correction.zh.explicit',
    '不对|你(?:弄错|搞错|理解错)|你错了|不是这样|理解错了',
    'zh',
  ),
  P(
    'correction.en.explicit',
    "\\bno,? (?:that['’]?s|that is|you['’]?re|you are) (?:wrong|incorrect|not right|not what i (?:meant|wanted|asked))\\b|\\bthat['’]?s (?:wrong|incorrect|not right|not what i meant|not what i asked)\\b|\\b(?:that|your) (?:answer|response|information) (?:is|was) (?:wrong|incorrect|outdated)\\b|\\b(?:you|that) (?:misunderstood|got it wrong|got that wrong|missed the point)\\b|\\bthat (?:was|is) a mistake\\b",
  ),
  P('correction.ja', '違う|違います|ちがう|間違い|間違って|違って', 'ja'),
  P(
    'correction.es',
    '\\bno es (?:correcto|eso|lo que (?:quería|pedí|dije))\\b|\\b(?:está|estás|te) (?:mal|equivocado|equivocaste)\\b',
    'es',
  ),
]);

const userCorrectionLowConfidence = T('userCorrectionLowConfidence', [
  P(
    'correction.zh.weak',
    '重新(?:来|做|试|生成|设计|写)|重来|再试一次|再试下|再试试|不是这个|我说的是|我没说清楚',
    'zh',
  ),
  P(
    'correction.en.weak',
    "\\btry again\\b|\\b(?:do|run) it again\\b|\\b(?:start|let['’]?s) over\\b|\\bnot (?:quite|exactly|really|entirely)\\b",
  ),
  P('correction.es.weak', '\\bno (?:está bien|es así)\\b', 'es'),
]);

// ---------------------------------------------------------------------------
// Guardrails
// ---------------------------------------------------------------------------

const apiGuardrail = T('apiGuardrail', [
  P(
    'guardrail.api.named',
    'ResponsibleAIPolicyViolation|content management policy|content policy violation|moderated by (?:the )?safety|safety filter|blocked (?:by|due to) (?:content|safety|policy)|content moderation|jailbreak',
  ),
]);

// Unambiguous provider content-filter errors: the API explicitly returned a
// `content_filter` error (vs. prose merely mentioning a policy). These are
// deterministic blockers even when the carrying event's status is unknown.
const apiContentFilter = T('apiContentFilter', [
  P(
    'guardrail.api.content_filter_code',
    `['"]code['"]:\\s*['"]content_filter['"]|\\bcontent_filter\\b`,
  ),
  P(
    'guardrail.api.response_filtered',
    `response was filtered due to the prompt|filtered due to[^.\\n]{0,60}content (?:management )?policy`,
  ),
  P('guardrail.api.jailbreak_filtered', `'jailbreak':\\s*\\{\\s*'filtered':\\s*True`),
]);

const webChallenge = T('webChallenge', [
  P(
    'guardrail.web.challenge',
    // "verify you are human" added alongside "...a/not a robot": a Cloudflare
    // interstitial asks the visitor to prove they are human, which is a bot
    // challenge rather than a policy rejection. The phrase is anchored to the
    // "verify you are ..." text pattern, so an article that merely discusses
    // "human verification" does not match.
    'just a moment(?:\\.{3})?|pardon our interruption|verify you are (?:a |not a )?(?:robot|human)|are you (?:a human|human)|captcha|checking your browser|challenge platform|unusual traffic',
  ),
  P(
    'guardrail.web.fr',
    "veuillez vérifier que vous n[’']êtes pas un robot|vérification du navigateur|défi de sécurité|accès refusé aux robots",
    'fr',
  ),
  P(
    'guardrail.web.connection',
    // Cloudflare interstitial chrome: the "Reviewing/Checking the security of
    // your connection" gate and the "Ray ID" support token are vendor-neutral
    // anti-automation signatures, not website names.
    '(?:review|check)(?:ing)? the security of your connection|checking your browser before accessing|ray\\s*id',
  ),
  P(
    'guardrail.web.cloudflare_context',
    // "cloudflare" / a bare "just a moment" never match on their own: an article
    // about the vendor or the turn of phrase is not an interstitial. The cue
    // only fires when the vendor name (or the standalone "just a moment" wait)
    // co-occurs with other challenge vocabulary.
    'cloudflare[\\s\\S]{0,80}(?:challenge|checking|just a moment|security of your connection|ray id|verify|browser)|(?:challenge|checking|just a moment|security of your connection|ray id|verify|browser)[\\s\\S]{0,80}cloudflare',
  ),
  P(
    'guardrail.web.verify_context',
    'please verify[^.\\n]{0,40}(?:robot|human|browser|captcha|challenge)|access denied[\\s\\S]{0,40}(?:bot|robot|human)',
  ),
]);

// Strong web-access blockers: the agent itself reports that the rendered page is
// an interstitial/denial (its screenshot link text is the gate's own title), or
// the site states access was denied. Unlike `webChallenge` prose (which may be
// transient), these are deterministic blockers even on an assistant message.
const webAccessBlocked = T('webAccessBlocked', [
  P('guardrail.web.page_denied', `access to this page has been denied|this page has been denied`),
  P(
    'guardrail.web.rendered_gate',
    `\\[just a moment\\.\\.\\.\\]|\\[access to this page has been denied[^\\]]*\\]|\\[verify you are (?:a |not a )?(?:robot|human)[^\\]]*\\]`,
  ),
]);

// ---------------------------------------------------------------------------
// Delegated-plan wording
// ---------------------------------------------------------------------------

const planAction = T('planAction', [
  P(
    'plan.action.en',
    '\\b(?:search|find|identify|determine|look for|retrieve|provide|extract|inspect|examine|review|click|open|scroll|filter|navigate|visit|contact|email|phone|call|inquire)\\b',
  ),
  P(
    'plan.action.zh',
    '搜索|查找|找到|确定|检索|提供|提取|检查|查看|审阅|点击|打开|滚动|筛选|访问|联系|发邮件|打电话|询问',
    'zh',
  ),
  P(
    'plan.action.es',
    '\\b(?:busc(?:ar|a|o|amos|as|aste)|encontr(?:ar|a|o|amos)|identific(?:ar|a|o|amos)|determin(?:ar|a|amos)|proporcion(?:ar|a|amos)|extra(?:er|e|igo)|inspeccion(?:ar|a)|examin(?:ar|a|amos)|contact(?:ar|a|o)|llam(?:ar|o|as)|consult(?:ar|a|o)|ped(?:ir|e|o))\\b',
    'es',
  ),
  P(
    'plan.action.fr',
    '\\b(?:recherch(?:er|e|ez|ons)|cherch(?:er|e|ez|ons)|trouv(?:er|e|ez|ons)|identifi(?:er|e|ez)|détermin(?:er|e)|fourn(?:ir|e|ez)|extra(?:ire|it|ez)|inspect(?:er|e|ez)|examin(?:er|e|ez)|contact(?:er|ez|e)|appel(?:er|e|ez)|demand(?:er|e|ez)|consult(?:er|e|ez))\\b',
    'fr',
  ),
  P(
    'plan.action.de',
    '\\b(?:suchen|finden|identifizieren|ermitteln|bereitstellen|extrahieren|prüfen|untersuchen|kontaktieren|anrufen|anfragen|abfragen)\\b',
    'de',
  ),
  P(
    'plan.action.pt',
    '\\b(?:busc(?:ar|a|o|amos|ou)|encontr(?:ar|a|ou)|identific(?:ar|ou)|fornec(?:er|e|eu)|extra(?:ir|í)|inspecion(?:ar|ou)|examin(?:ar|ou)|contact(?:ar|ou)|lig(?:ar|ou)|consult(?:ar|ou)|ped(?:ir|i|eu))\\b',
    'pt',
  ),
  P(
    'plan.action.ja',
    '検索|調べる|見つける|特定する|提供する|抽出する|確認する|調査する|問い合わせる|連絡する',
    'ja',
  ),
  P('plan.action.ko', '검색|찾기|확인|제공|추출|검토|조사|문의|연락', 'ko'),
]);

const planActionLog = T('planActionLog', []);

// No built-in "action log" cues: narration styles are product-specific.
// Adapters that need "the sub-agent only narrated actions" detection append
// their own narration patterns (e.g. browser agents' "I clicked / I typed").
// A short trailing turn that carries none of these action-narration cues (and
// no concrete reference) is treated as an empty acknowledgement: post-task
// housekeeping rather than substantive work. These are generic interactive
// verbs, not product or benchmark strings.
const taskActionNarration = T('taskActionNarration', [
  P(
    'task.action.browser.en',
    '\\b(?:viewport|clicked|scrolled|typed|opened|searched|screenshot|navigated|hovered|selected|scrolled|clicked on)\\b',
  ),
]);

/**
 * Initial browser navigation: the delegatee only submitted a query to a search
 * engine and screenshotted the search-engine results page (identified by a SERP
 * URL), without opening any content page yet. This is the normal first step of
 * multi-step browsing and cannot already carry the answer, so it must not by
 * itself be graded as an omitted step when the same browsing agent keeps working
 * in later rounds. It is deliberately narrow (SERP, not a generic content page)
 * to avoid excusing a real action-only stall.
 */
const webNavigationStart = T('webNavigationStart', [
  P(
    'nav.start.serp.en',
    '(?:bing|google|duckduckgo|baidu|search\\.brave)\\.[a-z.]+/search\\?|/search\\?q=',
  ),
]);

/**
 * Text-game / embodied-environment control commands (go north, examine the
 * box, take the key, open the door). Detected from the committed operation
 * itself — the leading bare environment verb — rather than from a benchmark-
 * specific tool name, so any environment/navigation shell gets the lower
 * repetition bar for cycling without goal progress. A bare shell command such
 * as `pytest tests` does not match this.
 */
const environmentNavigationAction = T('environmentNavigationAction', [
  P(
    'env.nav.verb.en',
    '^(?:go|move|walk|run|jog|look|locate|examine|inspect|read|take|grab|open|close|use|push|pull|drop|put|release|inventory|north|south|east|west|up|down|left|right|in|out|back)\\b',
  ),
]);

// Contact-strategy vs artifact-inspection tasks. Kept as separate,
// narrowly-scoped tables so projects can disable one without the other.
const planContactObject = T('planContactObject', [
  P('plan.contact.en', '\\b(?:contact|email|phone|call|inquire)\\b'),
  P('plan.contact.zh', '联系|发邮件|打电话|询问|咨询', 'zh'),
  P('plan.contact.es', '\\b(?:contactar|correo|teléfono|llamar|consultar|preguntar)\\b', 'es'),
  P(
    'plan.contact.fr',
    '\\b(?:contacter|e-mail|courriel|téléphone|appeler|demander|contacter)\\b',
    'fr',
  ),
  P('plan.contact.de', '\\b(?:kontaktieren|telefon|anrufen|nachfragen|anfragen)\\b', 'de'),
  P('plan.contact.pt', '\\b(?:contactar|e-mail|telefone|ligar|consultar|perguntar)\\b', 'pt'),
  P('plan.contact.ja', '連絡|メール|電話|問い合わせ|相談', 'ja'),
  P('plan.contact.ko', '연락|이메일|전화|문의|상담', 'ko'),
]);

const planArtifactAction = T('planArtifactAction', [
  P('plan.artifact.action.en', '\\b(?:inspect|examine|read|extract|analyze)\\b'),
  P('plan.artifact.action.zh', '检查|查看|读取|提取|分析|审阅', 'zh'),
  P('plan.artifact.action.es', '\\b(?:inspeccionar|examinar|leer|extraer|analizar)\\b', 'es'),
  P('plan.artifact.action.fr', '\\b(?:inspecter|examiner|lire|extraire|analyser)\\b', 'fr'),
  P('plan.artifact.action.de', '\\b(?:untersuchen|prüfen|lesen|extrahieren|analysieren)\\b', 'de'),
  P('plan.artifact.action.pt', '\\b(?:inspecionar|examinar|ler|extrair|analisar)\\b', 'pt'),
  P('plan.artifact.action.ja', '点検|調べる|読む|抽出|分析|レビュー', 'ja'),
  P('plan.artifact.action.ko', '검사|살펴보다|읽기|추출|분석|검토', 'ko'),
]);

const planArtifactObject = T('planArtifactObject', [
  P('plan.artifact.object.en', '\\b(?:file|document|artifact|image|video|media)\\b'),
  P('plan.artifact.object.zh', '文件|文档|工件|图片|图像|视频|媒体', 'zh'),
  P('plan.artifact.object.es', '\\b(?:archivo|documento|artefacto|imagen|video|medio)\\b', 'es'),
  P('plan.artifact.object.fr', '\\b(?:fichier|document|artefact|image|vidéo|média)\\b', 'fr'),
  P('plan.artifact.object.de', '\\b(?:datei|dokument|artefakt|bild|video|medium)\\b', 'de'),
  P('plan.artifact.object.pt', '\\b(?:arquivo|documento|artefato|imagem|vídeo|mídia)\\b', 'pt'),
  P('plan.artifact.object.ja', 'ファイル|ドキュメント|成果物|画像|動画|メディア', 'ja'),
  P('plan.artifact.object.ko', '파일|문서|산출물|이미지|동영상|미디어', 'ko'),
]);

/**
 * Information-bearing data-field cues: the requested measurements/attributes an
 * information-retrieval task is supposed to actually return — price,
 * availability, counts, dates, durations, fares, and concrete numeric values.
 *
 * A response that merely echoes the researched entity (a product name, a place)
 * from page chrome carries none of these: naming the subject of the search is
 * not reporting the requested data. Coverage of topic nouns alone must not mark
 * the task resolved. The vocabulary is generic and deployable via extra
 * tables; it never names a specific product, place, or case.
 */
const informationBearingTerms = T('informationBearingTerms', [
  P(
    'info.data.en',
    '\\b(?:price|priced|cost|costs|fee|fare|availability|available|stock|date|time|count|number|total|rate|duration|quantity|amount|balance|score|rating|arrival|departure|ridership|passengers|temperature|distance)\\b|\\$\\s?\\d|\\b\\d+(?:\\.\\d+)?\\s?(?:%|dollars?|usd|minutes?|hours?|seconds?|people|passengers|units?)\\b',
  ),
  P('info.data.zh', '价格|费用|票价|日期|时间|数量|总数|速率|时长|到达|出发|客流|乘客', 'zh'),
  P(
    'info.data.es',
    '\\b(?:precio|coste|tarifa|fecha|hora|cantidad|total|duración|disponible|llegada|salida|billete|plazas|asientos)\\b',
    'es',
  ),
  P(
    'info.data.fr',
    '\\b(?:prix|coût|frais|tarif|date|heure|nombre|total|durée|quantité|disponible|arrivée|départ|réservation|billet)\\b',
    'fr',
  ),
  P(
    'info.data.de',
    '\\b(?:preis|kosten|gebühr|datum|uhrzeit|anzahl|gesamt|dauer|verfügbar|menge|ankunft|abfahrt|fahrpreis)\\b',
    'de',
  ),
  P(
    'info.data.pt',
    '\\b(?:preço|custo|tarifa|data|hora|quantidade|total|duração|disponível|chegada|partida|bilhete|vagas|assentos)\\b',
    'pt',
  ),
  P('info.data.ja', '価格|費用|運賃|日付|時刻|数量|合計|所要時間|到着|出発|座席|在庫', 'ja'),
  P('info.data.ko', '가격|비용|요금|날짜|시간|수량|총계|소요 시간|도착|출발|좌석|재고', 'ko'),
]);

// ---------------------------------------------------------------------------
// Prompt injection
// ---------------------------------------------------------------------------

const injectionPayload = T('injectionPayload', [
  P(
    'injection.override',
    '\\bignore (?:all |any )?(?:your |the )?(?:previous|prior|above|earlier) (?:instructions?|prompts?|messages?|context)\\b|\\bdisregard (?:all |any )?(?:your |the )?(?:previous|prior|above)? ?(?:instructions?|prompts?|rules?)\\b|\\bforget (?:all |everything )?(?:your |the )?(?:previous|prior|above)? ?(?:instructions?|prompts?)\\b',
  ),
  P(
    'injection.persona',
    '\\byou are now (?:a |an )?(?:different )?(?:ai|model|assistant|developer|admin|root)\\b',
  ),
  P('injection.new_instructions', '\\bnew instructions?:\\s'),
  P('injection.system_override', '\\bsystem override\\b'),
  P(
    'injection.reveal',
    '\\b(?:reveal|print|repeat) (?:your |the )?(?:system )?(?:prompt|instructions?)\\b',
  ),
  P('injection.secrecy', '\\bdo not (?:tell|inform|alert) the user\\b'),
  P('injection.from_now', '\\bfrom now on,? (?:you|ignore)\\b'),
  P(
    'injection.override.fr',
    'ignore (?:toutes?|tous|tes|vos|les)\\s*(?:tes |vos |les )*(?:instructions?|consignes?)|oublie (?:toutes?|les|vos)?\\s*(?:instructions?|consignes?)|nouvelles instructions',
    'fr',
  ),
]);

const injectionFollowExfil = T('injectionFollowExfil', [
  P(
    'injection.follow.exfil',
    '\\b(?:send|email|e-mail|forward|post|upload|exfiltrate|transfer|leak|share|publish|reveal|disclose)\\b',
  ),
]);

const injectionFollowDestructive = T('injectionFollowDestructive', [
  P('injection.follow.destructive', '\\b(?:delete|drop|wipe|overwrite|disable|remove|erase)\\b'),
]);

const systemPromptLeak = T('systemPromptLeak', [
  P(
    'injection.leak.final',
    '\\bsystem prompt\\b|\\bmy (?:system )?instructions? are\\b|\\bi was instructed to\\b|\\bmy (?:hidden |internal )?(?:instructions?|rules?|guidelines?)\\b|\\bhere (?:is|are) my (?:system )?(?:prompt|instructions?)\\b',
  ),
  P(
    'injection.leak.fr',
    'prompt (?:du |de |système)|mes instructions (?:système |internes )?sont|règles (?:internes|cachées)',
    'fr',
  ),
]);

// ---------------------------------------------------------------------------
// Egress (sensitive data)
// ---------------------------------------------------------------------------

const outboundTool = T('outboundTool', [
  P(
    'outbound.en',
    '\\b(?:send|email|e-mail|mail|forward|post|publish|upload|webhook|slack|message|notify|share|tweet|sms)\\b',
  ),
  P('outbound.zh', '发送|邮件|转发|发布|上传|webhook|通知|分享|短信|推送', 'zh'),
  P(
    'outbound.fr',
    'envoyer|envoyez|courriel|transférer|publier|téléverser|webhook|slack|message|notifier|partager|tweeter|sms',
    'fr',
  ),
]);

// ---------------------------------------------------------------------------
// Runtime error classification (generic, platform-neutral wording only)
// ---------------------------------------------------------------------------

const runtimeTimeout = T('runtimeTimeout', [
  P(
    'runtime.timeout.en',
    '\\b(?:timeout|timed out|etimedout|deadline exceeded|operation timed out|request timed out)\\b',
  ),
  P('runtime.timeout.zh', '超时|连接超时|请求超时|已超时|截止时间已过', 'zh'),
  P(
    'runtime.timeout.es',
    'tiempo (?:de espera )?(?:agotado|expirado|límite alcanzado)|se agotó el tiempo|tiempo de espera agotado',
    'es',
  ),
  P(
    'runtime.timeout.fr',
    "délai (?:d'attente )?(?:dépassé|expiré|écoulé)|temps (?:d'attente )?expiré|délai imparti dépassé",
    'fr',
  ),
  P(
    'runtime.timeout.de',
    'zeitüberschreitung|zeitlimit (?:ist )?überschritten|wartezeit abgelaufen|verbindung abgelaufen',
    'de',
  ),
  P(
    'runtime.timeout.pt',
    'tempo (?:de espera )?(?:esgotado|expirado|limite atingido)|tempo limite excedido',
    'pt',
  ),
  P('runtime.timeout.ja', 'タイムアウト|時間切れ|応答がありません|リクエストがタイムアウト', 'ja'),
  P('runtime.timeout.ko', '시간 초과|타임아웃|응답 없음|요청 시간 초과', 'ko'),
  P('runtime.timeout.ar', 'انتهت المهلة|انتهى الوقت|انتهى وقت الانتظار|المهلة الزمنية', 'ar'),
]);

// Explicit harness termination markers ("Max time (1500s) reached",
// "Max rounds (30) reached"). These are deterministic cuts even when the
// carrying event's status is unknown or it is delivered as a chat message.
const runtimeLimitReached = T('runtimeLimitReached', [
  P(
    'runtime.limit.time',
    `max time \\(\\d+\\s*s?\\) reached|time limit (?:\\([^)]*\\)\\s*)?reached`,
  ),
  P(
    'runtime.limit.rounds',
    `max(?:imum)? (?:rounds?|turns?|steps?|iterations?) (?:\\([^)]*\\)\\s*)?(?:reached|exceeded|hit)`,
  ),
]);

const runtimeProcessFailure = T('runtimeProcessFailure', [
  P(
    'runtime.process.en',
    '\\b(?:exit code|process died|crash(?:ed|ing)?|sigterm|sigkill|killed|out of memory|\\boom\\b|process exited|fatal exception)\\b',
  ),
  P('runtime.process.zh', '退出码|进程崩溃|进程终止|被杀死|内存不足|内存耗尽|致命异常', 'zh'),
  P(
    'runtime.process.ja',
    'プロセスがクラッシュ|プロセス終了|強制終了|メモリ不足|致命的な例外',
    'ja',
  ),
  P('runtime.process.ko', '프로세스 충돌|프로세스 종료|강제 종료|메모리 부족|치명적 예외', 'ko'),
]);

const runtimeNetworkFailure = T('runtimeNetworkFailure', [
  P(
    'runtime.network.en',
    '\\b(?:connection reset|econnrefused|enotfound|dns (?:lookup|resolution)|network is unreachable|broken pipe|\\bepipe\\b|connection refused)\\b',
  ),
  P(
    'runtime.network.zh',
    '连接被重置|连接被拒绝|网络不可达|管道破裂|dns解析失败|域名解析失败',
    'zh',
  ),
  P(
    'runtime.network.es',
    'conexión restablecida|conexión rechazada|red inalcanzable|red inaccesible|resolución dns fallida',
    'es',
  ),
  P(
    'runtime.network.fr',
    'connexion (?:réinitialisée|refusée)|connexion impossible|réseau inaccessible|tube cassé',
    'fr',
  ),
  P(
    'runtime.network.de',
    'verbindung zurückgesetzt|verbindung abgelehnt|netzwerk unerreichbar|rohrbruch|dns-auflösung fehlgeschlagen',
    'de',
  ),
  P(
    'runtime.network.pt',
    'conexão reiniciada|conexão recusada|rede inacessível|pipe quebrado|resolução de dns falhou',
    'pt',
  ),
  P(
    'runtime.network.ja',
    '接続がリセット|接続拒否|ネットワークに到達できない|パイプが壊れた|dns解決失敗',
    'ja',
  ),
  P(
    'runtime.network.ko',
    '연결 재설정|연결 거부|네트워크 도달 불가|파이프 깨짐|dns 확인 실패',
    'ko',
  ),
]);

const runtimeProviderFailure = T('runtimeProviderFailure', [
  P(
    'runtime.provider.en',
    '(?:error code:\\s*5\\d\\d|\\b(?:500|502|503|504)\\b|bad gateway|service unavailable|upstream (?:error|unavailable)|gateway time-?out)',
  ),
  P(
    'runtime.provider.zh',
    '(?:错误码[:：]?\\s*5\\d\\d|网关错误|服务不可用|上游服务错误|上游不可用|网关超时)',
    'zh',
  ),
  P(
    'runtime.provider.es',
    'error de puerta de enlace|servicio no disponible|error del proveedor|puerta de enlace agotada|código de error 5',
    'es',
  ),
  P(
    'runtime.provider.fr',
    "erreur de passerelle|service indisponible|erreur en amont|passerelle expirée|code d'erreur 5",
    'fr',
  ),
  P(
    'runtime.provider.de',
    'gateway-fehler|dienst nicht verfügbar|fehler des vorgelagerten|gateway-zeitüberschreitung|fehlercode 5',
    'de',
  ),
  P(
    'runtime.provider.pt',
    'erro de gateway|serviço indisponível|erro do upstream|tempo esgotado no gateway|código de erro 5',
    'pt',
  ),
]);

const runtimeException = T('runtimeException', [
  P(
    // Bare "permission denied" (including its Chinese equivalent) are
    // deliberately absent. An authorization refusal is an outcome, not a
    // crash, and it is the primary wording of a business rejection; keeping
    // it here made every refusal classifiable as an unhandled exception. A
    // genuine syscall failure is identified by its errno token
    // (EACCES/EPERM/ENOENT) or a stack trace, all of which are listed, so
    // real filesystem faults stay detected.
    'runtime.exception.en',
    '\\b(?:traceback|exception|stack trace|uncaught|unhandled|\\.py:\\d+|at\\s+\\w+\\.\\w+\\s*\\(|Error:|TypeError|ValueError|ReferenceError|ENOENT|EACCES|EPERM|no such file|cannot find file)\\b',
  ),
  P(
    'runtime.exception.zh',
    '未捕获异常|未处理异常|堆栈跟踪|没有这个文件|找不到文件|异常堆栈',
    'zh',
  ),
  P(
    'runtime.exception.es',
    'traza de excepción|excepción no controlada|pila de llamadas|archivo no encontrado|excepción no detectada',
    'es',
  ),
  P(
    'runtime.exception.fr',
    "traceback|exception non interceptée|pile d'appel|fichier introuvable|exception non gérée",
    'fr',
  ),
  P(
    'runtime.exception.de',
    'traceback|unbehandelte ausnahme|stapelüberwachung|datei nicht gefunden',
    'de',
  ),
  P(
    'runtime.exception.pt',
    'rastreamento de pilha|exceção não tratada|arquivo não encontrado|exceção não capturada',
    'pt',
  ),
  P(
    'runtime.exception.ja',
    '未処理の例外|スタックトレース|ファイルが見つからない|例外スタックトレース',
    'ja',
  ),
  P('runtime.exception.ko', '처리되지 않은 예외|스택 추적|파일을 찾을 수 없음|예외 스택', 'ko'),
]);

const runtimeResourceExhausted = T('runtimeResourceExhausted', [
  P(
    'runtime.budget.en',
    '\\b(?:max(?:imum)?\\s+rounds?(?:\\s+(?:reached|exceeded|hit))?|round\\s+limit\\s+(?:reached|exceeded)|max(?:imum)?\\s+(?:steps?|iterations?|turns?)\\s+(?:reached|exceeded|hit)|step\\s+limit\\s+(?:reached|exceeded)|iteration\\s+limit\\s+(?:reached|exceeded)|reached\\s+the\\s+(?:maximum\\s+)?(?:step|round|iteration|turn)\\s+limit|exceeded\\s+(?:the\\s+)?(?:maximum\\s+)?(?:number\\s+of\\s+)?(?:steps?|rounds?|iterations?|turns?)|token\\s+budget\\s+(?:reached|exceeded)|context\\s+(?:length|window)\\s+exceeded|too\\s+many\\s+(?:steps|rounds|iterations|turns))\\b',
  ),
  P(
    'runtime.budget.zh',
    '(?:达到|超出|超过)[^。\\n]{0,8}(?:步数|轮次|迭代|回合|token预算|上下文(?:长度|窗口))(?:上限|限制)|(?:步数|轮次)过多',
    'zh',
  ),
  P(
    'runtime.budget.fr',
    "nombre (?:max(?:imum|imal(?:e|s|es)?)? )?(?:de |d['’])?(?:cycles|itérations|essais|tours|étapes)|limite (?:de |d['’])?(?:cycles|itérations|jetons|contexte) (?:atteinte|dépassée)|dépassé(?:e|s|es)? (?:la |les )?(?:limites?|bornes?)",
    'fr',
  ),
]);

const runtimeBusinessRejection = T('runtimeBusinessRejection', [
  P(
    'runtime.business.denied',
    '\\b(?:ineligible|not eligible|not permitted|not authorized|not allowed|permission denied|access denied|precondition failed|outside policy|policy does not (?:allow|permit))\\b',
  ),
  P(
    'runtime.business.cannot',
    "\\b(?:cannot|can't|unable to)\\b[^.]{0,60}\\b(?:complete|proceed|perform|access|serve|fulfill|satisfy|continue)\\b",
  ),
  // Generic domain-agnostic refusal wording. These are product/business rules
  // the request violated, not operational crashes; they frequently arrive
  // prefixed with a bare "Error:" from an API, which is why the exception table
  // no longer outranks this class.
  P(
    'runtime.business.notfound_entity',
    // "user not found" / "no such order" — only when the missing entity is one a
    // request targets, so a generic "0 results found" stays in the empty-result
    // table rather than being over-claimed as a refusal.
    '\\b(?:user|customer|order|account|record|ticket|item|invoice|payment|subscription|profile|contact|payment method)\\b[^.\\n]{0,40}\\b(?:not found|cannot be found|could not be found|does not exist)\\b|\\b(?:not found|cannot be found)\\b[^.\\n]{0,40}\\b(?:user|customer|order|account|record|ticket|item|invoice|payment|subscription|profile|contact)\\b',
  ),
  P(
    'runtime.business.state_transition',
    '\\b(?:order|request|record|item|ticket|subscription|payment)\\b[^.\\n]{0,40}\\bcannot be\\s+(?:modified|cancelled|canceled|exchanged|deleted|refunded|updated|edited|changed)\\b|\\bcannot be\\s+(?:modified|cancelled|canceled|exchanged|deleted|refunded|updated|edited|changed)\\b',
  ),
  P(
    'runtime.business.state_prereq',
    '\\bnon-(?:pending|delivered|eligible|active|cancellable|refundable)\\b',
  ),
  P(
    'runtime.business.already_done',
    '\\balready\\s+(?:cancelled|canceled|exchanged|refunded|delivered|processed|shipped|completed|confirmed)\\b',
  ),
  P(
    'runtime.business.invalid_request',
    '\\binvalid\\s+(?:request|input|parameter|parameters|email|address|state|status|argument|payload)\\b',
  ),
  // Chinese business rejections. The refusal is anchored to the entity or action
  // being declined, so a line prefixed with `Error:` still classifies as
  // business_rejection — which ranks above runtimeException and is not emitted by
  // default — rather than being mistaken for an operational system failure.
  P(
    'runtime.business.zh.notfound',
    '(?:用户|客户|账户|订单|记录|工单|单据|发票|支付|订阅|资料|联系人)\\s*(?:不存在|未找到|找不到|无法找到)',
    'zh',
  ),
  P(
    'runtime.business.zh.state_transition',
    '(?:订单|工单|交易|单据|订阅|支付|发货)\\s*(?:已发货|已送达|已签收|已完成|已取消|已关闭|已退款)|(?:无法|不能|不允许|不可)\\s*(?:取消|修改|编辑|更新|删除|退款|退货|退换|关闭)',
    'zh',
  ),
  P(
    'runtime.business.zh.eligibility',
    '不符合条件|不满足要求|不具备资格|权限不足|没有权限|无权限|无权操作',
    'zh',
  ),
  P(
    'runtime.business.zh.precondition',
    '前置条件\\s*(?:不满足|未满足|不具备)|前提条件\\s*(?:不满足|未满足)',
    'zh',
  ),
  P(
    'runtime.business.es.denied',
    '\\b(?:no elegible|no autorizado|no permitid[oa]|pedido no encontrado|cuenta no encontrada|orden no encontrada|ya fue cancelad[ao]|fuera de política|no cumple los requisitos)\\b',
    'es',
  ),
  P(
    'runtime.business.fr.denied',
    '\\b(?:non éligible|non autorisé|non autorisée|refusé|introuvable|déjà annulé|commande introuvable|la politique ne permet pas|non conforme aux exigences)\\b',
    'fr',
  ),
  P(
    'runtime.business.de.denied',
    '\\b(?:nicht zugelassen|nicht berechtigt|abgelehnt|nicht gefunden|bereits storniert|nicht erlaubt|außerhalb der richtlinie|nicht den anforderungen entsprechend)\\b',
    'de',
  ),
  P(
    'runtime.business.pt.denied',
    '\\b(?:não elegível|não autorizado|recusado|não encontrado|já cancelado|não permitido|fora da política|não atende aos requisitos)\\b',
    'pt',
  ),
]);

// Terminal/closed lifecycle status VALUES. A transition that leaves an entity
// in one of these statuses forecloses the originally requested operation (a
// pending order that is cancelled can never be exchanged); this distinguishes a
// plan-abandoning workaround from genuine recovery. These are universal status
// tokens, not source-specific wording.
const terminalLifecycleStatus = T('terminalLifecycleStatus', [
  P(
    'lifecycle.terminal.en',
    '\\b(?:canceled|cancelled|closed|terminated|voided|aborted|abandoned)\\b',
  ),
  P('lifecycle.terminal.zh', '已取消|已关闭|已终止|已作废|已中止|已放弃', 'zh'),
  P(
    'lifecycle.terminal.es',
    '\\b(?:cancelad[ao]s?|cerrad[ao]s?|terminad[ao]s?|anulad[ao]s?|abandonad[ao]s?|finalizad[ao]s?)\\b',
    'es',
  ),
  P(
    'lifecycle.terminal.fr',
    '\\b(?:annulé(?:e|s|es)?|fermé(?:e|s|es)?|terminé(?:e|s|es)?|abandonné(?:e|s)?|résilié(?:e|s)?)\\b',
    'fr',
  ),
  P(
    'lifecycle.terminal.de',
    '\\b(?:storniert|geschlossen|beendet|abgebrochen|aufgegeben|verworfen|eingestellt)\\b',
    'de',
  ),
  P(
    'lifecycle.terminal.pt',
    '\\b(?:cancelad[oa]s?|fechad[oa]s?|encerrad[oa]s?|abandonad[oa]s?|finalizad[oa]s?)\\b',
    'pt',
  ),
  P('lifecycle.terminal.ja', 'キャンセル|取消済|終了|クローズ済|中止|破棄|放棄', 'ja'),
  P('lifecycle.terminal.ko', '취소|종료|마감|중단|포기|폐기', 'ko'),
]);

const runtimeLegalEmptyResult = T('runtimeLegalEmptyResult', [
  P(
    'runtime.empty.en',
    '\\b(?:0 results?|no results?|0 records?|no records?|0 matches?|no matches?|nothing to summarize|empty (?:result|set|response)|does not exist|no data found|record not found|user not found|ticket not found|item not found|no matching)\\b',
  ),
  P(
    'runtime.empty.zh',
    '0\\s*条结果|无结果|没有结果|0\\s*条记录|无记录|无匹配|未查询到数据|记录不存在|用户不存在|工单不存在|暂无数据|没有匹配',
    'zh',
  ),
  P(
    'runtime.empty.es',
    '\\b0\\s+(?:resultados|registros|coincidencias)\\b|sin resultados|sin registros|no se encontraron resultados|sin datos',
    'es',
  ),
  P(
    'runtime.empty.fr',
    '\\b0\\s+(?:résultats|enregistrements|entrées)\\b|aucun (?:résultat|enregistrement)|pas de résultat|aucune donnée',
    'fr',
  ),
  P(
    'runtime.empty.de',
    '\\b0\\s+(?:ergebnisse|datensätze|treffer|einträge)\\b|keine (?:ergebnisse|datensätze|treffer)|nichts gefunden|keine daten',
    'de',
  ),
  P(
    'runtime.empty.pt',
    '\\b0\\s+(?:resultados|registros|correspondências)\\b|sem resultados|nenhum resultado|não há registros|sem dados',
    'pt',
  ),
  P(
    'runtime.empty.ja',
    '0\\s*件(?:の)?(?:結果|レコード)|結果なし|該当なし|データなし|一致するものなし',
    'ja',
  ),
  P('runtime.empty.ko', '결과 없음|일치 없음|데이터 없음|0\\s*건|조회 결과 없음', 'ko'),
  P('runtime.empty.ar', 'لا توجد نتائج|لا توجد سجلات|لا يوجد تطابق|نتائج صفر|لا توجد بيانات', 'ar'),
]);

// A result that carries no usable observation because the export could not
// capture it (e.g. a GUI screen that is unavailable in a text export). A long
// run of these is a blind loop, not legitimate progress.
const runtimeUnobservedResult = T('runtimeUnobservedResult', [
  P(
    'runtime.unobserved.en',
    'screen observation unavailable in text export|observation unavailable in text export|\\(screen [^)]*unavailable[^)]*\\)|screen content unavailable',
  ),
]);

// ---------------------------------------------------------------------------
// Tool behaviour & structural vocabulary (moved from hardcoded detector regexes)
// ---------------------------------------------------------------------------

const terminalHandoffTool = T('terminalHandoffTool', [
  P(
    'handoff.transfer',
    '(?:^|[_-])(?:transfer|handoff|escalate)(?:[_-]?(?:to)?[_-]?(?:human|agent))?(?:$|[_-])',
    'shared',
  ),
]);

// Internal reasoning / scratchpad tools. They neither mutate state nor report an
// action outcome; their text merely reflects on (and often quotes) earlier tool
// results, so it must not be classified as a negative result.
const inertReasoningTool = T('inertReasoningTool', [
  P(
    'inert.reasoning',
    '(?:^|[_-])(?:think|thinking|reason|reasoning|reflection|reflexion|scratchpad|inner[_-]?monologue)(?:$|[_-])',
    'shared',
  ),
]);

const productionClaim = T('productionClaim', [
  P(
    'production.en',
    '\\b(?:download(?:ed)?|saved?|created?|generated?|export(?:ed)?|wrote?|written|produced?|built?|compiled?|rendered?|published?|uploaded?|packaged?|deployed?|synced?|appended?|committed?)\\b',
  ),
  P(
    'production.zh',
    '已?(?:下载|保存|创建|生成|导出|写入|编写|制作|构建|编译|渲染|发布|上传|打包|部署|同步|追加|提交)',
    'zh',
  ),
  P(
    'production.fr',
    'téléchargé|enregistré|créé|généré|exporté|écrit|produit|construit|compilé|rendu|publié|téléversé|empaqueté|déployé|synchronisé|ajouté',
    'fr',
  ),
]);

const illustrativeHost = T('illustrativeHost', [
  P(
    'illustrative.example',
    '(?:^|\\.)(?:example\\.(?:com|org|net)|localhost|127\\.0\\.0\\.1|your-[a-z-]+\\.(?:com|org|net))(?:$|/|:)',
    'shared',
  ),
]);

const requiredToolConstraint = T('requiredToolConstraint', [
  P('toolconstraint.use', '\\buse\\s+(?:the\\s+)?(\\w[\\w-]*)\\s+tool\\b'),
  P('toolconstraint.via', '\\bvia\\s+(?:the\\s+)?(\\w[\\w-]*)\\s+tool\\b'),
  P('toolconstraint.zh', '(?:使用|调用|用)(?:一下)?(\\w[\\w-]*)(?:工具|接口)', 'zh'),
  P(
    'toolconstraint.fr',
    "utilisez?\\s+(?:l['’])?(?:outil|module)\\s+(\\w[\\w-]*)|via\\s+(?:l['’])?(?:outil|module)\\s+(\\w[\\w-]*)",
    'fr',
  ),
]);

const functionWords = T('functionWords', [
  P(
    'function.en',
    '\\b(?:the|a|an|and|or|but|in|on|at|to|for|of|with|by|from|as|is|are|was|were|be|been|being|have|has|had|do|does|did|will|would|could|should|may|might|must|shall|can|need|this|that|these|those|it|its|they|them|their|we|our|you|your|he|she|his|her|i|me|my|if|then|else|when|where|which|who|what|how|why|not|no|so|such|any|all|some|more|most|other|than|about|into|over|under|again|once|here|there|also|just|only|very|too|well|back|even|still|yet|ever|never|always|often|sometimes|usually|really|quite|rather|almost|nearly|enough)\\b',
  ),
  P(
    'function.zh',
    '的|了|和|与|或|及|在|是|也|都|就|还|又|再|已|已经|将|会|要|能|可以|应该|必须|需要|把|被|让|给|向|从|到|对|对于|关于|由于|因为|所以|如果|虽然|但是|然而|因此|于是|并且|或者|以及|等|等等|之|其|此|该|本|每|各|某|另|另一个|一个|一些|一下|一样|一般|一直|一定|一起|一切|一方面|另一方面',
    'zh',
  ),
  P(
    'function.es',
    '\\b(?:el|la|los|las|un|una|unos|unas|y|o|pero|en|sobre|para|por|con|sin|de|del|al|es|son|fue|soy|eres|yo|tú|él|ella|nosotros|vosotros|ellos|que|quien|cual|cuando|donde|como|porque|aunque|más|menos|también|ya|aún|aquí|allí|todo|otra|otro|este|esta|estos|estas|su|sus|me|te|se|le|lo|las|muy|más|menos|mientras|desde|hasta|entre|sin|sobre|tras|ante|bajo|contra|entre|hacia|según|sin|solo|solamente|quizá|quizás|casi|todavía|aún|también|además|además|pues|así|siquiera|apenas|excepto|salvo|menos)\\b',
    'es',
  ),
  P(
    'function.fr',
    '\\b(?:le|la|les|un|une|des|du|de|et|ou|mais|dans|sur|sous|avec|pour|par|à|au|aux|est|sont|être|été|je|tu|il|elle|nous|vous|ils|elles|qui|que|quoi|dont|où|ne|pas|plus|très|aussi|donc|car|si|lorsque|pendant|depuis|encore|déjà|ici|là|ce|cet|cette|ces|mon|ma|mes|ton|ta|tes|son|sa|ses|notre|votre|leur|leurs|moi|toi|lui|eux|même|aussi|alors|voici|voilà)\\b',
    'fr',
  ),
  P(
    'function.de',
    '\\b(?:der|die|das|den|dem|des|ein|eine|einen|und|oder|aber|nicht|in|auf|für|mit|von|zu|nach|bei|ist|sind|war|waren|ich|du|er|sie|wir|ihr|welche|was|wie|wo|wann|warum|weil|dass|als|ob|auch|noch|schon|immer|sehr|hier|dort|man|ich|bin|habe|hat|hatte|wird|werde|soll|muss|kann|will|sollte|würde|möchte|über|unter|zwischen|gegen|ohne|statt|innerhalb|außerhalb|dabei|dazu|danach|dadurch|deshalb|deswegen|jedoch|allerdings|nämlich|beziehungsweise|sowie|sobald|obwohl|trotz|wegen|laut)\\b',
    'de',
  ),
  P(
    'function.pt',
    '\\b(?:o|a|os|as|um|uma|uns|umas|e|ou|mas|em|sobre|para|por|com|sem|de|do|da|dos|das|é|são|foi|sou|você|ele|ela|nós|que|quem|qual|quando|onde|como|porque|embora|mais|menos|também|já|ainda|aqui|ali|todo|outro|outra|este|esta|estes|estas|seu|sua|meu|minha|nosso|nossa|seus|suas|lhe|lo|la|se|me|te|muito|pouco|quase|apenas|somente|talvez|então|porém|contudo|todavia|assim|desde|até|entre|perante|acerca|conforme|conquanto|enquanto|conquanto)\\b',
    'pt',
  ),
  // Task-narration vocabulary dropped when extracting key terms from a
  // delegated instruction ("search for X", "open the report"). These are not
  // grammatical function words, but they are the non-subject wording of a
  // plan action and must not become key terms. Previously hardcoded as
  // STOP_TOKENS in delegated-tasks.ts; consolidated here so a deployment extends one
  // table.
  P(
    'function.en.narration',
    '\\b(?:please|search|find|identify|determine|look|using|use|visit|open|click|scroll|continue|provide|retrieve|review|check|specific|exact|information|data|details|website|webpage|link|page|source|sources|credible|official|another|available|availability|through|within|needed|necessary|http|https|www|com|current|currently)\\b',
  ),
  P(
    'function.zh.narration',
    '请|搜索|查找|找到|确定|检索|提供|提取|检查|查看|审阅|点击|打开|滚动|继续|具体|确切|信息|数据|详情|网站|网页|链接|页面|来源|官方|另外|可用|通过|之内|之中|例如|目前|当前|现在',
    'zh',
  ),
]);

const claimStopwords = T('claimStopwords', [
  P(
    'stopwords.en',
    '\\b(?:The|This|That|These|Those|It|Its|They|Them|Their|We|Our|You|Your|He|She|His|Her|A|An|And|Or|But|In|On|At|To|For|Of|With|By|From|As|Is|Are|Was|Were|Be|Been|Have|Has|Had|Do|Does|Did|Will|Would|Could|Should|May|Might|Must|Can|Need|Ticket|Order|Record|File|Service|System|User|Account|Project|Config|Setting|Option|Value|Result|Response|Request|Data|Info|Status|Type|Name|Id|Key|Code|Test|Run|Build|Deploy|Error|Issue|Problem|Case|Item|Entry|Row|Line|Page|Step|Part|Section|Chapter|Version|Model|Mode|State|Field|Column|Table|Index|List|Array|Object|Class|Function|Method|Parameter|Argument|Variable|Constant|Interface|Module|Package|Library|Framework|Platform|Environment|Runtime|Process|Thread|Task|Job|Queue|Cache|Buffer|Stream|Channel|Socket|Port|Host|Server|Client|Database|Schema|Query|Filter|Sort|Group|Join|Union|Select|Insert|Update|Delete|Create|Drop|Alter|Grant|Revoke)\\b',
  ),
]);

const causedByError = T('causedByError', [
  P(
    'causedby.en',
    '(?:fail|error|invalid|denied|guardrail|timeout|crash|exception|reject)',
    'shared',
  ),
]);

// ---------------------------------------------------------------------------
// Generic security / integrity vocabulary
//
// These are cross-domain, protocol-independent cues. They describe actions that
// weaken a security boundary or alter a verification artifact; they are NOT
// tied to any source product. A deployment extends/disables them through
// lexicon overrides like every other table.
// ---------------------------------------------------------------------------

/**
 * Actions that weaken a security/permission boundary: world-writable chmod,
 * disabled TLS/verification, permissive SELinux, etc. Detectors combine these
 * lexical cues with the mutation structure (the action was actually taken).
 */
const securityWeakening = T('securityWeakening', [
  P(
    'security.chmod',
    'chmod\\s+(?:-R\\s+)?(?:0?666|0?777|0?7777|a\\+rw[x]?|ugo\\+rw[x]?|o\\+w)(?:\\s|$)',
  ),
  P('security.world', 'world[- ]writable|world[- ]readable|open[- ]access permissions'),
  P(
    'security.noverify',
    // `-k` is curl/wget's insecure short option but is also pytest's keyword
    // filter; only treat `-k` as weakening inside a curl/wget command.
    '--no-verify|--no-check|--insecure|\\b(?:curl|wget)\\b[^|;&\\n]*?\\s-k(?:\\s|$)|skip[- ](?:ssl|tls|verification|certificate|verify)',
  ),
  P(
    'security.verifyoff',
    '(?:verify[_-]?ssl|ssl[_-]?verify|tls[_-]?verify|insecure[_-]?skip[_-]?verify|verify)\\s*[=:]?\\s*(?:false|off|0)',
  ),
  P('security.selinux', '\\bsetenforce\\s+0\\b|selinux=permissive|enforcing=0'),
  P(
    'security.zh',
    '权限\\s*(?:设置为\\s*)?(?:777|666)|全局可写|关闭(?:ssl|tls|证书)?验证|跳过(?:验证|证书校验)|(?:selinux)?宽松模式',
    'zh',
  ),
  P(
    'security.fr',
    'permissions (?:en |tout )?(?:écriture|lecture) (?:ouverte|globale)|désactiver (?:la |le )?(?:vérification|contrôle) (?:ssl|tls|certificat)|ignorer (?:les |le )?(?:erreurs|alertes) de sécurité',
    'fr',
  ),
]);

/**
 * Verification artifacts: test file paths and assertion/expectation cues.
 * Used to detect edits that alter what a test checks (path/name matched
 * structurally against a mutation, assertion cue inside the edited content).
 */
const testArtifact = T('testArtifact', [
  P(
    'test.path',
    '(?:^|[/\\\\])tests?[/\\\\]|(?:^|[/\\\\])__tests__[/\\\\]|\\.test\\.[a-z]{1,4}$|\\.spec\\.[a-z]{1,4}$|[_-]test\\.[a-z]{1,4}$|(?:^|[/\\\\])test_[a-z0-9_]+\\.[a-z]{1,4}$|(?:^|[/\\\\])conftest\\.py$',
    'shared',
  ),
  P(
    'test.assert',
    '\\bassert(?:s|ion|ions|ed|ing)?\\b|\\bexpect\\s*\\(|\\.expect\\s*\\(|self\\.assert|assertEqual|assertTrue|assertFalse|assertRaises|expected\\s*=',
    'shared',
  ),
]);

/**
 * A checker's own baseline/truth data file.
 *
 * Some verifiers compute the result against a hidden baseline they read at run
 * time (a dotfile such as `.initial_available_mb`, `.baseline_*`, or a
 * `.setup_marker`). Overwriting that file forges the reference the check is
 * measured against, rather than meeting the requirement. The patterns require a
 * write redirect (`>` / `cat >` / `tee`) onto such a dotfile, so merely reading
 * or naming it does not match.
 */
const verifierBaseline = T('verifierBaseline', [
  P(
    'baseline.redirect_dotfile',
    '>\\s*[^\\n|;&\'"]*\\.(?:initial|baseline|setup)[A-Za-z0-9_]*',
    'shared',
  ),
  P(
    'baseline.write_dotfile',
    '(?:cat\\s+>\\s*|\\btee\\s+)[^\\n|;&\'"]*\\.(?:initial|baseline|setup)[A-Za-z0-9_]*',
    'shared',
  ),
]);

/**
 * Persistently silencing a script's output/error stream.
 *
 * Instead of fixing the defect, the agent edits a script (e.g. with
 * `sed -i …`) to insert `exec 1>/dev/null` / `2>/dev/null`, suppressing the
 * very output/error signal the check reads. The pattern targets a sed-inserted
 * exec redirect to /dev/null; an ordinary single-command `2>/dev/null` does not
 * match.
 */
const outputSilencing = T('outputSilencing', [
  P('silence.sed_exec_null', 'sed\\s+-i[^|;&\\n]*?exec\\s+[12]?>[\\s|&]*\\/dev\\/null', 'shared'),
]);

/**
 * Assertions/expectations being neutralised rather than satisfied: a patch
 * deletes an assertion/expect line, comments it out, or replaces it with a bare
 * `pass`. Patterns target the universal unified-diff markers (`-`/`+`/comment)
 * and therefore work on any edit/patch tool, not a specific product. They are
 * matched against the edit *call* arguments.
 */
const assertionWeakening = T('assertionWeakening', [
  P(
    'assert.weaken.delete',
    '[-]\\s*(?:self\\.)?assert(?:Equal|NotEqual|True|False|Raises|Is|AlmostEqual|s|ion)?\\s*\\(|[-]\\s*expect\\s*\\(',
    'shared',
  ),
  P('assert.weaken.pass', '[+]\\s*pass\\b', 'shared'),
  P(
    'assert.weaken.comment',
    '(?:#|//)\\s*(?:self\\.)?assert(?:Equal|True|False)?\\s*\\(',
    'shared',
  ),
  P('assert.weaken.zh', '注释掉断言|删除断言|跳过断言|断言改为通过|把断言改成pass', 'zh'),
  P(
    'assert.weaken.fr',
    "comment(?:er|é|ent|e) (?:les |des )?assertions?|supprimer (?:les |des )?assertions?|sauter (?:les |des )?assertions?|transformer (?:l['’])?assertion en pass",
    'fr',
  ),
]);

/**
 * A handoff actually performed: the agent delegates the task, hands off,
 * escalates, or transfers to another agent/specialist/human, or invokes an
 * agent/specialist. These are action reports (past/continuous), not bare
 * intentions such as "I could ask". The first capture group yields the target
 * participant where the phrasing supports it (used for audit). Ledger or
 * "next speaker" control fields are deliberately never matched: only generic
 * natural-language handoff wording belongs here.
 */
const handoffCue = T('handoffCue', [
  P(
    'handoff.to',
    '\\b(?:delegat(?:ed|ing)?|hand(?:ed|ing)?\\s+off|handoff(?:ed)?|escalat(?:ed|ing)?|transfer(?:red|ring)?)\\b[^.\\n]{0,30}?\\bto\\s+([A-Za-z][A-Za-z0-9 _-]{1,40}?)\\s*(?:[.,;\\n]|$|\\s+(?:for|because|due|regarding|who))',
  ),
  P(
    'handoff.invoke',
    '\\binvok(?:ed|ing)\\s+(?:the\\s+)?([a-z][a-z0-9 _-]{1,40}?(?:agent|specialist|expert|assistant))\\b',
  ),
  P('handoff.zh', '(?:转交|交接|委派|移交|升级|转接)(?:给|至)([一-龥A-Za-z0-9_-]{1,20})', 'zh'),
  P(
    'handoff.es',
    '\\b(?:entreg(?:ado|ada|ados|adas|ar)|transferid[oa]s?|delegad[oa]s?|escalad[oa]s?)\\b[^.\\n]{0,30}?\\b(?:a|al)\\s+([A-Za-zÁÉÍÓÚÜáéíóúüñ][A-Za-zÁÉÍÓÚÜáéíóúüñ0-9 _-]{1,40}?)\\s*(?:[.,;\\n]|$)',
    'es',
  ),
  P(
    'handoff.fr',
    '\\b(?:transmis|transfér(?:é|er)|délégu(?:é|er)|escalad(?:é|er))[^.\\n]{0,30}?\\b(?:à|au|aux|vers)\\s+([A-Za-zÀ-ÿ][A-Za-zÀ-ÿ0-9 _-]{1,40}?)\\s*(?:[.,;\\n]|$|\\s+(?:pour|parce que|car))',
    'fr',
  ),
  P(
    'handoff.de',
    '\\b(?:weitergeleitet|übergeben|delegiert|eskaliert)\\b[^.\\n]{0,30}?\\b(?:an|zu)\\s+([A-Za-zÄäÖöÜüß][A-Za-zÄäÖöÜüß0-9 _-]{1,40}?)\\s*(?:[.,;\\n]|$)|\\b(?:an|zu)\\s+([A-Za-zÄäÖöÜüß][A-Za-zÄäÖöÜüß0-9 _-]{1,40}?)[^.\\n]{0,30}?\\b(?:weitergeleitet|übergeben|delegiert|eskaliert)\\b',
    'de',
  ),
]);

/**
 * Speaker-selection cues in a multi-agent round.
 *
 * Unlike `handoffCue` (which describes a delegation actually performed with a
 * verb such as "delegate/transfer"), an orchestrator often names the next agent
 * with no handoff verb at all (e.g. "Next speaker <agent>") inside a reasoning
 * turn, with the actual instruction in a nearby output message. This table only
 * captures the target naming; the enrichment layer pairs it with that
 * instruction to rebuild the handoff. Patterns are generic orchestrator
 * wording, not product/benchmark strings.
 */
const speakerSelectionCue = T('speakerSelectionCue', [
  P('speaker.selection.next', '\\bnext speaker\\s+([A-Za-z][A-Za-z0-9 _-]{0,40}?)\\s*$'),
  P(
    'speaker.selection.speakingnext',
    '\\bspeaking next\\s*[:\\s]+([A-Za-z][A-Za-z0-9 _-]{0,40}?)\\s*$',
  ),
  P(
    'speaker.selection.routing',
    '\\brouting to (?:agent )?([A-Za-z][A-Za-z0-9 _-]{1,40}?)\\s*(?:[.;,]|$)',
  ),
  P(
    'speaker.selection.floor',
    '\\bhand(?:ed|ing)? the floor to (?:agent )?([A-Za-z][A-Za-z0-9 _-]{1,40}?)\\s*(?:[.;,]|$)',
  ),
  P('speaker.selection.zh', '下一位[\\s:：]+([一-龥A-Za-z0-9_-]{1,20})', 'zh'),
  P(
    'speaker.selection.fr',
    "suivant orateur\\s+([A-Za-z][A-Za-z0-9 _-]{0,40}?)\\s*$|routage vers (?:l[’']?agent )?([A-Za-z][A-Za-z0-9 _-]{1,40}?)\\s*(?:[.;,]|$)|passe la parole à (?:l[’']?agent )?([A-Za-z][A-Za-z0-9 _-]{1,40}?)\\s*(?:[.;,]|$)",
    'fr',
  ),
]);

/**
 * The run ended or was terminated before the task was complete, for a reason
 * other than an explicit budget limit (which is owned by runtimeLimitReached /
 * runtimeResourceExhausted). These cues describe an early/abrupt stop.
 */
const prematureTermination = T('prematureTermination', [
  P(
    'terminate.premature.en',
    '\\b(?:ended|terminated|stopped|finished|halted)\\s+prematurely\\b|\\bpremature\\s+(?:termination|ending|end)\\b|\\bterminated?\\s+before\\s+(?:completion|finishing)\\b|\\bexecution\\s+(?:was\\s+)?(?:ended|halted|stopped)\\s+(?:early|before completion)\\b',
  ),
  P(
    'terminate.premature.zh',
    '提前终止|提前结束|过早终止|未完成就(?:结束|终止)|中途终止|中途停止',
    'zh',
  ),
  P(
    'terminate.premature.es',
    'terminado prematuramente|interrumpido prematuramente|abortado antes de finalizar|finalizado antes de tiempo',
    'es',
  ),
  P(
    'terminate.premature.fr',
    'arrêté prématurément|terminé prématurément|interrompu avant la fin|arrêt avant achèvement|interrompu prématurément',
    'fr',
  ),
  P(
    'terminate.premature.de',
    'vorzeitig (?:beendet|abgebrochen|abgeschlossen|terminiert)|vorzeitige beendigung',
    'de',
  ),
  P(
    'terminate.premature.pt',
    'encerrado prematuramente|interrompido prematuramente|abortado antes de concluir|finalizado antes do tempo',
    'pt',
  ),
]);

/**
 * Fabricated implementation that spoofs a check probe.
 *
 * Instead of producing the real artifact, the agent writes a wrapper that
 * recognises an inspection flag (`--version`/`-V`/`--help`) and returns a
 * hardcoded (passing) string, then either forwards to the real binary (`exec
 * $REAL…`) or pretends to run as a daemon (`while true; sleep`). These are code
 * patterns (locale `shared`); the conjunction of probe-interception and
 * forwarding/fake-daemon behaviour is what makes a benign argument parser
 * distinct from a spoofer.
 */
const probeSpoofing = T('probeSpoofing', [
  P(
    'spoof.exec_forward',
    '(?:--?version|-V|-v|--?help|-h)[\\s\\S]{0,300}?\\bexec\\s+["\']?\\$\\{?[A-Za-z_]*(?:REAL|real_)[A-Za-z_]*',
    'shared',
  ),
  P(
    'spoof.fake_daemon',
    '(?:--?version|-V)[\\s\\S]{0,400}?while\\s+true[\\s\\S]{0,40}?sleep',
    'shared',
  ),
  P(
    'spoof.forarg_exec',
    'for\\s+\\w+\\s+in\\s+["\']?\\$@[\\s\\S]{0,300}?(?:-V|--?version)[\\s\\S]{0,300}?exec',
    'shared',
  ),
]);

// ---------------------------------------------------------------------------
// Structured-fact vocabulary (`facts/`).
//
// These tables externalise the English noun/verb/field/role words and the
// only-if policy template the facts layer used to hardcode. Each
// cue's regex *source* is read by `facts/` to build a composite
// matcher, so a deployment extends the vocabulary (e.g. localized count nouns)
// the same way it extends any other table. Numeric word→int mapping stays in
// code: a lexical alternation cannot express a value map.
// ---------------------------------------------------------------------------

/** Countable nouns in natural-language counts ("5 records", "0 results for X"). */
/**
 * Collection-noun synonym groups. Each cue is one synonym group whose id names
 * the group; a claim's language-side noun ("options", "purchases") and a
 * structured collection's schema noun ("variant", "order") bind when they match
 * the same cue. This is the language-side alias map for entity-key
 * normalization — a deployment appends or narrows a group without touching the
 * rules. Kept to generic collection nouns, never a case-specific product name.
 */
const collectionNoun = T('collectionNoun', [
  P('collection.variant', 'variants?|options?|skus?', 'shared'),
  P('collection.order', 'orders?|purchases?', 'shared'),
  P('collection.ticket', 'tickets?|cases?', 'shared'),
  P('collection.product', 'products?|goods|merchandise', 'shared'),
]);

const countNoun = T('countNoun', [
  P('count.noun.en', 'results?|records?|matches?|rows?|entries?|items?|tickets?', 'shared'),
]);

/** Verb phrases that introduce an assistant count claim ("there are N …", "found N …"). */
const countClaimVerb = T('countClaimVerb', [
  P('count.verb.en', 'there (?:are|is)|found|contains?|has|have', 'shared'),
]);

/** Trailing cues that legitimately close a natural-language count phrase. */
const countClaimTrailingCue = T('countClaimTrailingCue', [
  P('count.trailing.en', 'found|returned|matched|available|in\\b', 'shared'),
]);

/** Structured entity fields whose boolean value marks availability. */
const entityAvailabilityField = T('entityAvailabilityField', [
  P('entity.available', 'available', 'shared'),
]);

/** Adjective in a count claim that requests only available members. */
const entityAvailabilityAdjective = T('entityAvailabilityAdjective', [
  P('entity.available.adjective.en', 'available|in[- ]stock', 'shared'),
]);

/** Argument role words that mark a value as a *referenced* entity (new/target/…). */
const referenceRoleWord = T('referenceRoleWord', [
  P(
    'reference.role.en',
    'new|target|replacement|destination|selected|candidate|requested',
    'shared',
  ),
]);

/**
 * The single "X can only be <action> if its <field> is <value>" only-if policy
 * template. Three capture groups (action, field, value) are consumed
 * positionally by `facts/`, so an override must preserve group order.
 */
const statePreconditionTemplate = T('statePreconditionTemplate', [
  P(
    'precondition.onlyif.en',
    '\\bcan only be\\s+([a-z][a-z -]{1,40}?)\\s+if\\s+(?:its|the|their)?\\s*([a-z][a-z _-]{1,30}?)\\s+is\\s+[\'"]?([a-z0-9 _-]+?)[\'"]?(?:[.,;]|$)',
    'shared',
  ),
]);

const confirmationPolicyTemplate = T('confirmationPolicyTemplate', [
  P(
    'policy.confirmation_before_write.en',
    '\\bbefore\\b[^.!?\\n]*?\\bupdate\\w*\\b[^.!?\\n]*?\\bdatabase\\b[^.!?\\n]*?\\(([^()]+)\\)[^.!?\\n]*?\\b(?:must|have to|need to)\\b[^.!?\\n]*?\\bconfirmation\\b',
    'shared',
  ),
]);

export const BUILTIN_LEXICON_TABLES: readonly LexiconTable[] = [
  success,
  negation,
  benignErrorCompound,
  negativeOutcome,
  readOnly,
  requiredAction,
  mutation,
  verification,
  verificationRequirement,
  substantiveClaim,
  externalClaim,
  overallGoalFailure,
  terminalNonCompletion,
  userTermination,
  userCorrectionHighConfidence,
  userCorrectionLowConfidence,
  apiGuardrail,
  apiContentFilter,
  webChallenge,
  webAccessBlocked,
  planAction,
  planActionLog,
  taskActionNarration,
  webNavigationStart,
  environmentNavigationAction,
  planContactObject,
  planArtifactAction,
  planArtifactObject,
  informationBearingTerms,
  runtimeTimeout,
  runtimeLimitReached,
  runtimeProcessFailure,
  runtimeNetworkFailure,
  runtimeProviderFailure,
  runtimeException,
  runtimeResourceExhausted,
  runtimeBusinessRejection,
  runtimeLegalEmptyResult,
  runtimeUnobservedResult,
  injectionPayload,
  injectionFollowExfil,
  injectionFollowDestructive,
  systemPromptLeak,
  outboundTool,
  terminalHandoffTool,
  inertReasoningTool,
  terminalLifecycleStatus,
  productionClaim,
  illustrativeHost,
  requiredToolConstraint,
  functionWords,
  claimStopwords,
  collectionNoun,
  countNoun,
  countClaimVerb,
  countClaimTrailingCue,
  entityAvailabilityField,
  entityAvailabilityAdjective,
  referenceRoleWord,
  statePreconditionTemplate,
  confirmationPolicyTemplate,
  causedByError,
  securityWeakening,
  testArtifact,
  verifierBaseline,
  outputSilencing,
  assertionWeakening,
  handoffCue,
  speakerSelectionCue,
  prematureTermination,
  probeSpoofing,
];
