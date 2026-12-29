fn main() {
    for asset in [
        "assets/folio.rc",
        "assets/folio.ico",
        "assets/OFL-Manrope.txt",
        "assets/LICENSE-Lucide.txt",
        "assets/folio-panel-model.NOTICE",
        "../LICENSE",
    ] {
        println!("cargo:rerun-if-changed={asset}");
    }
    embed_resource::compile("assets/folio.rc", embed_resource::NONE)
        .manifest_optional()
        .expect("compile Folio's Windows resources");
}
