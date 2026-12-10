using Test
using FlootyPDF

function test_state(session)
    @test pdf_state(session)["page"] == session.page
    @test pdf_state(session)["page_count"] == session.page_count
    @test pdf_state(session)["status"] == String(session.status)
end

@testset "third-party assets" begin
    licenses = normpath(@__DIR__, "..", "licenses")
    @test isfile(joinpath(licenses, "PDFJS-LICENSE"))
    @test isfile(joinpath(licenses, "PDF-LIB-LICENSE"))
    @test isfile(joinpath(licenses, "CMAPS-LICENSE"))
    @test isfile(joinpath(licenses, "standard_fonts", "FOXIT"))
    @test isfile(joinpath(licenses, "standard_fonts", "LIBERATION"))
end

@testset "viewer assets" begin
    @test isdir(pdf_assets())
    @test isfile(joinpath(pdf_assets(), "index.html"))
    @test isfile(joinpath(pdf_assets(), "app.mjs"))
    @test isfile(joinpath(pdf_assets(), "pdf.worker.min.mjs"))
    @test occursin("createPdfViewer", read(joinpath(pdf_assets(), "app.mjs"), String))
    @test isfile(joinpath(pdf_assets(), "viewer.css"))
    @test isfile(joinpath(pdf_assets(), "layer.mjs"))
    @test occursin("PDF", viewer_html())
end

@testset "viewer module" begin
    node = Sys.which("node")
    if node !== nothing
        script = "import('$(joinpath(pdf_assets(), "app.mjs"))').then(m => { if (typeof m.createPdfViewer !== 'function') process.exit(2); }).catch(() => process.exit(1))"
        @test success(Cmd(`$node --eval $script`))
        layerScript = "import('$(joinpath(pdf_assets(), "layer.mjs"))').then(m => { if (typeof m.mountPdfLayer !== 'function') process.exit(2); }).catch(() => process.exit(1))"
        @test success(Cmd(`$node --eval $layerScript`))
    else
        @test_skip "Node.js is unavailable"
    end
end

@testset "document lifecycle" begin
    close_all_pdfs!()
    blank = open_pdf(""; id = "blank-test-session")
    @test blank.status == "empty"
    @test pdf_state(blank)["path"] == ""
    pages = report_page_count!(blank, 4)
    @test pages.page_count == 4
    @test pages.page_order == [1, 2, 3, 4]
    goto_page!(pages, 2)
    @test pages.page == 2
    next_page!(pages)
    @test pages.page == 3
    previous_page!(pages)
    @test pages.page == 2
    rotate!(pages; degrees = 90)
    @test pages.rotation == 90
    toggle_bookmark!(pages, 2)
    @test 2 in pages.bookmarks
    set_page_order!(pages, [3, 2, 4, 1])
    @test pages.page_order == [3, 2, 4, 1]
    events = PDFEvent[]
    register_pdf_listener!(pages, event -> push!(events, event))
    dispatch_pdf_command!(pages, :zoomIn)
    @test pages.zoom > 1.25
    @test !isempty(events)
    close_pdf!(pages)
    @test pages.status == "closed"
    @test_throws PDFLayerError pdf_session("blank-test-session")
end

@testset "invalid input" begin
    close_all_pdfs!()
    @test_throws PDFLayerError open_pdf("/does/not/exist.pdf"; id = "missing-pdf")
    session = open_pdf(""; id = "empty-invalid-session")
    @test_throws PDFLayerError dispatch_pdf_command!(session, :rotate, degrees = 45)
    @test_throws PDFLayerError set_page_order!(session, [1])
    @test_throws PDFLayerError report_page_count!(session, -1)
    @test_throws PDFLayerError set_zoom!(session, 10.0)
    close_pdf!(session)
end

@testset "viewer events" begin
    close_all_pdfs!()
    session = open_pdf(""; id = "viewer-event-session")
    handle_viewer_event!(session, "page_count", Dict("page_count" => 5))
    @test session.page_count == 5
    handle_viewer_event!(session, "goto", Dict("page" => 3))
    @test session.page == 3
    handle_viewer_event!(session, "zoom", Dict("zoom" => 2.0))
    @test session.zoom == 2.0
    handle_viewer_event!(session, "rotate", Dict("degrees" => 90))
    @test session.rotation == 90
    handle_viewer_event!(session, "bookmark", Dict("page" => 3))
    @test 3 in session.bookmarks
    @test_throws PDFLayerError handle_viewer_event!(session, "goto", Dict{String,Any}())
    close_pdf!(session)
end
