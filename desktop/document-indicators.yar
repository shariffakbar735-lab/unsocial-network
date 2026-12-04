rule PDF_JavaScript_Action {
  meta:
    description = "PDF declares a JavaScript action"
  strings:
    $header = "%PDF-"
    $action = /\/JavaScript\b/
  condition:
    $header at 0 and $action
}

rule PDF_Embedded_Attachment {
  meta:
    description = "PDF declares an embedded file"
  strings:
    $header = "%PDF-"
    $file = /\/EmbeddedFile\b/
  condition:
    $header at 0 and $file
}
