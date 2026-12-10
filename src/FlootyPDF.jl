module FlootyPDF

using Dates
using UUIDs
import FlootyAbstract: AbstractSessionLayer

export PDFLayerError, PDFEvent, PDFSession
export pdf_assets, viewer_asset, viewer_html, pdf_viewer_url
export open_pdf, close_pdf!, close_all_pdfs!, pdf_session, pdf_sessions, pdf_state
export set_file!, set_bytes!, report_page_count!, goto_page!, next_page!, previous_page!
export set_zoom!, rotate!, toggle_bookmark!, set_page_order!
export register_pdf_listener!, unregister_pdf_listener!, dispatch_pdf_command!, handle_viewer_event!

struct PDFLayerError <: Exception
    message::String
end

Base.showerror(io::IO, err::PDFLayerError) = print(io, err.message)

struct PDFEvent
    session_id::String
    kind::Symbol
    payload::Dict{String,Any}
    timestamp::DateTime
end

mutable struct PDFSession <: AbstractSessionLayer
    id::String
    parent::Union{Nothing,String}
    children::Vector{String}
    path::String
    url::String
    page::Int
    page_count::Int
    zoom::Float64
    rotation::Int
    page_order::Vector{Int}
    bookmarks::Set{Int}
    annotations::Vector{String}
    notes::Vector{String}
    status::String
    interfaces::Vector{Symbol}
    layout::Symbol
    created_at::Float64
    viewer_version::String
    bytes::Vector{UInt8}
    source_name::String
end

function PDFSession(id::AbstractString, path::AbstractString = ""; parent::Union{Nothing,AbstractString} = nothing,
                    url::Union{Nothing,AbstractString} = nothing,
                    viewer_version::AbstractString = "0.1.0")
    sid = String(id)
    parentString = parent === nothing ? nothing : String(parent)
    status = isempty(path) ? "empty" : "ready"
    sessionUrl = url === nothing ? pdf_viewer_url(sid) : String(url)
    PDFSession(sid, parentString, String[], String(path), sessionUrl, 1, 0, 1.25, 0,
               Int[], Set{Int}(), String[], String[], status,
               Symbol[:pdf, :chat], :pdf, time(), String(viewer_version), UInt8[], String(path))
end

const PDF_SESSIONS = Dict{String,PDFSession}()
const PDF_LISTENERS = Dict{String,Vector{Any}}()
const PDF_LOCK = ReentrantLock()
const ASSET_DIR = normpath(@__DIR__, "..", "assets", "viewer")

pdf_assets() = ASSET_DIR

function viewer_asset(path::AbstractString = "index.html")
    isempty(path) && throw(PDFLayerError("empty viewer asset path"))
    file = normpath(ASSET_DIR, path)
    withinPackage = file == ASSET_DIR || startswith(file, ASSET_DIR * Base.Filesystem.path_separator)
    withinPackage && isfile(file) || throw(PDFLayerError("viewer asset not found: $path"))
    file
end

viewer_html() = read(viewer_asset("index.html"), String)

pdf_viewer_url(session::PDFSession; kwargs...) = pdf_viewer_url(session.id; kwargs...)

function pdf_viewer_url(id::AbstractString; prefix::AbstractString = "/viewer/index.html")
    base = strip(String(prefix))
    isempty(base) && throw(PDFLayerError("viewer URL prefix cannot be empty"))
    base * (contains(base, "?") ? "&" : "?") * "session=" * string(id)
end

function open_pdf(path::AbstractString = ""; id::AbstractString = "pdf-" * string(uuid4()),
                   parent::Union{Nothing,AbstractString} = nothing)
    path = strip(String(path))
    if !isempty(path)
        isfile(path) || throw(PDFLayerError("PDF file not found: $path"))
        endswith(lowercase(path), ".pdf") || throw(PDFLayerError("expected a .pdf file: $path"))
    end
    session = PDFSession(String(id), path; parent = parent)
    if !isempty(path)
        session.bytes = read(path)
    end
    lock(PDF_LOCK) do
        haskey(PDF_SESSIONS, session.id) && throw(PDFLayerError("PDF session already exists: $(session.id)"))
        PDF_SESSIONS[session.id] = session
        PDF_LISTENERS[session.id] = Any[]
    end
    return session
end

function pdf_session(id::AbstractString)
    session = lock(PDF_LOCK) do
        get(PDF_SESSIONS, String(id), nothing)
    end
    session === nothing && throw(PDFLayerError("PDF session not found: $id"))
    session
end

function pdf_sessions()
    lock(PDF_LOCK) do
        values(PDF_SESSIONS) |> collect
    end
end

function pdf_state(session::PDFSession)
    Dict{String,Any}(
        "id" => session.id,
        "path" => session.path,
        "page" => session.page,
        "page_count" => session.page_count,
        "zoom" => session.zoom,
        "rotation" => session.rotation,
        "page_order" => copy(session.page_order),
        "bookmarks" => sort(collect(session.bookmarks)),
        "annotations" => copy(session.annotations),
        "notes" => copy(session.notes),
        "status" => session.status,
        "parent" => session.parent,
        "children" => copy(session.children),
        "interfaces" => [String(iface) for iface in session.interfaces],
        "layout" => String(session.layout),
        "url" => session.url,
        "created_at" => session.created_at,
        "viewer_version" => session.viewer_version,
        "bytes" => copy(session.bytes),
        "source_name" => session.source_name,
    )
end

pdf_state(id::AbstractString) = pdf_state(pdf_session(id))

function _emit!(session::PDFSession, kind::Symbol, payload::Dict{String,Any} = Dict{String,Any}())
    event = PDFEvent(session.id, kind, copy(payload), now(UTC))
    listeners = lock(PDF_LOCK) do
        copy(get(PDF_LISTENERS, session.id, Any[]))
    end
    for listener in listeners
        try
            listener(event)
        catch err
            @debug "PDF listener failed" exception = (err, catch_backtrace())
        end
    end
    event
end

function set_bytes!(session::PDFSession, bytes::AbstractVector{UInt8}; name::AbstractString = "document.pdf")
    length(bytes) > 0 || throw(PDFLayerError("in-memory PDF is empty"))
    source = strip(String(name))
    isempty(source) && (source = "document.pdf")
    endswith(lowercase(source), ".pdf") || (source = source * ".pdf")
    data = collect(bytes)
    lock(PDF_LOCK) do
        session.bytes = data
        session.source_name = source
        session.path = source
        session.page = 1
        session.page_count = 0
        session.zoom = 1.25
        session.rotation = 0
        session.page_order = Int[]
        session.bookmarks = Set{Int}()
        session.annotations = String[]
        session.notes = String[]
        session.status = "ready"
    end
    _emit!(session, :bytes_set, Dict{String,Any}("name" => source, "size" => sizeof(Vector{UInt8}(data)), "bytes" => data))
    session
end

function set_file!(session::PDFSession, path::AbstractString)
    path = strip(String(path))
    if !isempty(path)
        isfile(path) || throw(PDFLayerError("PDF file not found: $path"))
        endswith(lowercase(path), ".pdf") || throw(PDFLayerError("expected a .pdf file: $path"))
    end
    lock(PDF_LOCK) do
        session.bytes = isfile(path) ? read(path) : UInt8[]
        session.source_name = isempty(path) ? "" : basename(path)
        session.path = path
        session.page = 1
        session.page_count = 0
        session.zoom = 1.25
        session.rotation = 0
        session.page_order = Int[]
        session.bookmarks = Set{Int}()
        session.annotations = String[]
        session.notes = String[]
        session.status = isempty(path) ? "empty" : "ready"
    end
    _emit!(session, :file_set, Dict{String,Any}("path" => path))
    session
end

function _clamp_page(session::PDFSession, page::Integer)
    page = Int(page)
    session.page_count > 0 && return clamp(page, 1, session.page_count)
    max(page, 1)
end

function report_page_count!(session::PDFSession, pages::Integer)
    pages >= 0 || throw(PDFLayerError("page count must be non-negative"))
    lock(PDF_LOCK) do
        session.page_count = Int(pages)
        isempty(session.page_order) && session.page_count > 0 && (session.page_order = collect(1:session.page_count))
        session.page = _clamp_page(session, session.page)
        session.status = session.page_count == 0 ? "empty" : "ready"
    end
    _emit!(session, :page_count, Dict{String,Any}("page_count" => session.page_count))
    session
end

function goto_page!(session::PDFSession, page::Integer)
    lock(PDF_LOCK) do
        session.page = _clamp_page(session, page)
    end
    _emit!(session, :goto, Dict{String,Any}("page" => session.page))
    session
end

next_page!(session::PDFSession) = goto_page!(session, session.page + 1)
previous_page!(session::PDFSession) = goto_page!(session, session.page - 1)

function set_zoom!(session::PDFSession, zoom::Real)
    zoom = float(zoom)
    0.25 <= zoom <= 4.0 || throw(PDFLayerError("zoom out of range (0.25..4.0)"))
    lock(PDF_LOCK) do
        session.zoom = zoom
    end
    _emit!(session, :zoom, Dict{String,Any}("zoom" => session.zoom))
    session
end

function rotate!(session::PDFSession; degrees::Integer = 90)
    degrees = Int(degrees)
    mod(degrees, 90) == 0 || throw(PDFLayerError("rotation must be a multiple of 90 degrees"))
    lock(PDF_LOCK) do
        session.rotation = mod(session.rotation + degrees, 360)
    end
    _emit!(session, :rotate, Dict{String,Any}("rotation" => session.rotation))
    session
end

function toggle_bookmark!(session::PDFSession, page::Integer = session.page)
    page = Int(page)
    session.page_count > 0 && 1 <= page <= session.page_count || throw(PDFLayerError("bookmark page out of range"))
    lock(PDF_LOCK) do
        if page in session.bookmarks
            delete!(session.bookmarks, page)
        else
            push!(session.bookmarks, page)
        end
    end
    _emit!(session, :bookmark, Dict{String,Any}("page" => page, "bookmarked" => page in session.bookmarks))
    session
end

function set_page_order!(session::PDFSession, order::AbstractVector{<:Integer})
    length(order) == session.page_count || throw(PDFLayerError("page order length does not match page count"))
    sorted = sort(collect(Int, order))
    sorted == collect(1:session.page_count) || throw(PDFLayerError("page order must contain every page exactly once"))
    lock(PDF_LOCK) do
        session.page_order = collect(Int, order)
    end
    _emit!(session, :page_order, Dict{String,Any}("page_order" => copy(session.page_order)))
    session
end

function register_pdf_listener!(session::PDFSession, listener)
    callable = listener
    lock(PDF_LOCK) do
        push!(get!(PDF_LISTENERS, session.id, Any[]), callable)
    end
    session
end

function unregister_pdf_listener!(session::PDFSession, listener)
    lock(PDF_LOCK) do
        listeners = get(PDF_LISTENERS, session.id, Any[])
        filter!(x -> !isequal(x, listener), listeners)
    end
    session
end

function dispatch_pdf_command!(session::PDFSession, command::Symbol; kwargs...)
    command == :goto && return goto_page!(session, Int(get(kwargs, :page, session.page)))
    command == :nextPage && return next_page!(session)
    command == :previousPage && return previous_page!(session)
    command == :zoomIn && return set_zoom!(session, session.zoom * 1.25)
    command == :zoomOut && return set_zoom!(session, session.zoom / 1.25)
    command == :rotate && return rotate!(session; degrees = Int(get(kwargs, :degrees, 90)))
    command == :bookmark && return toggle_bookmark!(session, Int(get(kwargs, :page, session.page)))
    command == :reorder && return set_page_order!(session, collect(Int, get(kwargs, :order, session.page_order)))
    command == :close && return close_pdf!(session)
    throw(PDFLayerError("unsupported PDF command: $command"))
end

function handle_viewer_event!(session::PDFSession, kind::AbstractString, payload::AbstractDict = Dict{String,Any}())
    localDict = Dict{String,Any}(String(k) => v for (k, v) in payload)
    sym = Symbol(kind)
    if sym == :page_count
        haskey(localDict, "page_count") || throw(PDFLayerError("missing page_count"))
        return report_page_count!(session, Int(localDict["page_count"]))
    elseif sym == :goto
        haskey(localDict, "page") || throw(PDFLayerError("missing page"))
        return goto_page!(session, Int(localDict["page"]))
    elseif sym == :zoom
        return set_zoom!(session, Float64(localDict["zoom"]))
    elseif sym == :rotate
        return rotate!(session; degrees = Int(get(localDict, "degrees", 90)))
    elseif sym == :bookmark
        return toggle_bookmark!(session, Int(get(localDict, "page", session.page)))
    elseif sym == :file_set
        return set_file!(session, String(get(localDict, "path", session.path)))
    elseif sym == :page_order
        return set_page_order!(session, Int.(get(localDict, "page_order", collect(1:session.page_count))))
    end
    throw(PDFLayerError("unsupported PDF viewer event: $kind"))
end

function close_pdf!(session::PDFSession)
    event = lock(PDF_LOCK) do
        delete!(PDF_SESSIONS, session.id)
        listeners = copy(get(PDF_LISTENERS, session.id, Any[]))
        delete!(PDF_LISTENERS, session.id)
        session.status = "closed"
        (session, listeners)
    end
    eventSession, listeners = event
    closedEvent = PDFEvent(eventSession.id, :closed, Dict{String,Any}(), now(UTC))
    for listener in listeners
        try
            listener(closedEvent)
        catch err
            @debug "PDF listener failed" exception = (err, catch_backtrace())
        end
    end
    session
end

function close_all_pdfs!()
    ids = lock(PDF_LOCK) do
        collect(keys(PDF_SESSIONS))
    end
    for id in ids
        close_pdf!(pdf_session(id))
    end
    nothing
end

end # module FlootyPDF
