<div class="tab-pane fade" id="fp-queue" role="tabpanel">
	<!-- Status pills with counts -->
	<ul class="nav nav-pills nav-sm fp-status-pills flex-wrap" data-queue-statuses>
		<li class="nav-item"><button class="nav-link active" type="button" data-queue-status="new">{{tx("feed-publisher:queue.status.new")}} <span class="badge text-bg-light border" data-count="new">0</span></button></li>
		<li class="nav-item"><button class="nav-link" type="button" data-queue-status="held">{{tx("feed-publisher:queue.status.held")}} <span class="badge text-bg-light border" data-count="held">0</span></button></li>
		<li class="nav-item"><button class="nav-link" type="button" data-queue-status="scheduled">{{tx("feed-publisher:queue.status.scheduled")}} <span class="badge text-bg-light border" data-count="scheduled">0</span></button></li>
		<li class="nav-item"><button class="nav-link" type="button" data-queue-status="moderation">{{tx("feed-publisher:queue.status.moderation")}} <span class="badge text-bg-light border" data-count="moderation">0</span></button></li>
		<li class="nav-item"><button class="nav-link" type="button" data-queue-status="published">{{tx("feed-publisher:queue.status.published")}} <span class="badge text-bg-light border" data-count="published">0</span></button></li>
		<li class="nav-item"><button class="nav-link" type="button" data-queue-status="failed">{{tx("feed-publisher:queue.status.failed")}} <span class="badge text-bg-light border" data-count="failed">0</span></button></li>
		<li class="nav-item"><button class="nav-link" type="button" data-queue-status="ignored">{{tx("feed-publisher:queue.status.ignored")}} <span class="badge text-bg-light border" data-count="ignored">0</span></button></li>
	</ul>

	<!-- Filters -->
	<form class="row g-2 align-items-end fp-queue-filters" id="fp-queue-filters" data-queue-filters autocomplete="off">
		<div class="col-12 col-md-4">
			<label class="form-label text-xs mb-1" for="fp-q">{{tx("feed-publisher:queue.search")}}</label>
			<input class="form-control form-control-sm" id="fp-q" name="q" type="search" maxlength="200">
		</div>
		<div class="col-6 col-md-4">
			<label class="form-label text-xs mb-1" for="fp-qfid">{{tx("feed-publisher:queue.feed")}}</label>
			<select class="form-select form-select-sm" id="fp-qfid" name="fid"></select>
		</div>
		<div class="col-6 col-md-4">
			<label class="form-label text-xs mb-1" for="fp-qcid">{{tx("feed-publisher:queue.category")}}</label>
			<select class="form-select form-select-sm" id="fp-qcid" name="cid"></select>
		</div>
		<div class="col-6 col-md-auto">
			<label class="form-label text-xs mb-1" for="fp-qfrom">{{tx("feed-publisher:queue.from")}}</label>
			<input class="form-control form-control-sm" id="fp-qfrom" name="from" type="date">
		</div>
		<div class="col-6 col-md-auto">
			<label class="form-label text-xs mb-1" for="fp-qto">{{tx("feed-publisher:queue.to")}}</label>
			<input class="form-control form-control-sm" id="fp-qto" name="to" type="date">
		</div>
		<div class="col-12 col-md-auto">
			<select class="form-select form-select-sm" name="sort">
				<option value="desc">{{tx("feed-publisher:queue.sort-desc")}}</option>
				<option value="asc">{{tx("feed-publisher:queue.sort-asc")}}</option>
			</select>
		</div>
		<!-- Scheduled articles only (see updateBulk in queue.js). -->
		<div class="col-12 col-md-auto d-none" data-planned-filter>
			<select class="form-select form-select-sm" name="planned" aria-label="{{tx("feed-publisher:queue.planned")}}">
				<option value="">{{tx("feed-publisher:queue.planned.all")}}</option>
				<option value="drip">{{tx("feed-publisher:queue.planned.drip")}}</option>
				<option value="hand">{{tx("feed-publisher:queue.planned.hand")}}</option>
			</select>
		</div>
		<div class="col-12 col-md-auto d-flex flex-wrap gap-2 align-items-center">
			<button class="btn btn-light btn-sm text-nowrap" type="button" data-queue-action="reset">{{tx("feed-publisher:queue.reset")}}</button>
			<button class="btn btn-light btn-sm" type="button" data-queue-action="refresh" title="{{tx("feed-publisher:queue.refresh")}}" aria-label="{{tx("feed-publisher:queue.refresh")}}"><i class="fa fa-rotate"></i></button>
			<button class="btn btn-light btn-sm text-nowrap" type="button" data-queue-action="catchup"><i class="fa fa-clock-rotate-left"></i> {{tx("feed-publisher:queue.catchup")}}</button>
			<button class="btn btn-light btn-sm" type="button" data-queue-action="help" title="{{tx("feed-publisher:queue.help")}} (? / H)" aria-label="{{tx("feed-publisher:queue.help")}}"><i class="fa fa-keyboard"></i></button>
		</div>
	</form>

	<!-- Catch-up panel -->
	<div class="card mb-3 d-none" data-catchup-card>
		<div class="card-header fw-semibold d-flex justify-content-between align-items-center">
			{{tx("feed-publisher:catchup.title")}}
			<button class="btn-close" type="button" data-catchup-action="close" aria-label="{{tx("feed-publisher:catchup.close")}}" title="{{tx("feed-publisher:catchup.close")}}"></button>
		</div>
		<div class="card-body">
			<p class="text-sm text-secondary mb-2" data-catchup-intro></p>
			<div class="row g-2 align-items-end mb-2">
				<div class="col-6 col-md-3">
					<label class="form-label text-xs mb-1" for="fp-cfrom">{{tx("feed-publisher:queue.from")}}</label>
					<input class="form-control form-control-sm" id="fp-cfrom" name="cfrom" type="date">
				</div>
				<div class="col-6 col-md-3">
					<label class="form-label text-xs mb-1" for="fp-cto">{{tx("feed-publisher:queue.to")}}</label>
					<input class="form-control form-control-sm" id="fp-cto" name="cto" type="date">
				</div>
				<div class="col-12 col-md-3">
					<label class="form-label text-xs mb-1" for="fp-cfid">{{tx("feed-publisher:queue.feed")}}</label>
					<select class="form-select form-select-sm" id="fp-cfid" name="cfid"></select>
				</div>
				<div class="col-12 col-md-3">
					<button class="btn btn-light btn-sm w-100" type="button" data-catchup-action="load"><i class="fa fa-list-check"></i> {{tx("feed-publisher:catchup.load")}}</button>
				</div>
			</div>
			<div data-catchup-list></div>
			<div class="d-flex flex-wrap gap-3 align-items-center mt-2 d-none" data-catchup-actions>
				<div class="form-check mb-0">
					<input class="form-check-input" type="radio" name="cdate" id="fp-cdate-publish" value="publish" checked>
					<label class="form-check-label text-sm" for="fp-cdate-publish">{{tx("feed-publisher:catchup.date-publish")}}</label>
				</div>
				<div class="form-check mb-0">
					<input class="form-check-input" type="radio" name="cdate" id="fp-cdate-article" value="article">
					<label class="form-check-label text-sm" for="fp-cdate-article">{{tx("feed-publisher:catchup.date-article")}}</label>
				</div>
				<button class="btn btn-primary btn-sm ms-md-auto" type="button" data-catchup-action="apply">{{tx("feed-publisher:catchup.apply")}}</button>
				<button class="btn btn-light btn-sm" type="button" data-catchup-action="close">{{tx("feed-publisher:feeds.form-cancel")}}</button>
			</div>
		</div>
	</div>

	<!-- Bulk bar -->
	<div class="d-flex flex-wrap gap-2 align-items-center fp-bulk" data-queue-bulk>
		<div class="form-check mb-0" data-queue-select>
			<input class="form-check-input" type="checkbox" id="fp-select-page" data-queue-select-page>
			<label class="form-check-label text-sm" for="fp-select-page" title="{{tx("feed-publisher:queue.select-page")}}" data-queue-select-label>{{tx("feed-publisher:queue.select-page")}}</label>
		</div>
		<button class="btn btn-link btn-sm p-0 d-none" type="button" data-queue-action="select-filter"></button>
		<!-- Each action is shown on the tabs listed in data-bulk-on (see queue.js). -->
		<div class="d-flex flex-wrap gap-2 align-items-center fp-bulk-actions">
			<button class="btn btn-sm btn-success" type="button" data-bulk="publish" data-bulk-on="new held failed" disabled><i class="fa fa-droplet"></i> {{tx("feed-publisher:queue.bulk-publish")}}</button>
			<button class="btn btn-sm btn-light" type="button" data-bulk="requeue" data-bulk-on="held scheduled failed ignored" title="{{tx("feed-publisher:queue.requeue-help")}}" disabled><i class="fa fa-rotate-left"></i> {{tx("feed-publisher:queue.bulk-requeue")}}</button>
			<button class="btn btn-sm btn-light" type="button" data-bulk="hold" data-bulk-on="new scheduled" disabled><i class="fa fa-bookmark"></i> {{tx("feed-publisher:queue.bulk-hold")}}</button>
			<button class="btn btn-sm btn-light" type="button" data-bulk="skip" data-bulk-on="new held scheduled failed" disabled><i class="fa fa-eye-slash"></i> {{tx("feed-publisher:queue.bulk-skip")}}</button>
			<button class="btn btn-sm btn-light" type="button" data-bulk="remove" data-bulk-on="published failed ignored" disabled><i class="fa fa-xmark"></i> {{tx("feed-publisher:queue.bulk-remove")}}</button>
			<select class="form-select form-select-sm fp-bulk-category" data-bulk-cid data-bulk-on="new held" title="{{tx("feed-publisher:queue.bulk-category")}}" aria-label="{{tx("feed-publisher:queue.bulk-category")}}" autocomplete="off" disabled></select>
			<!-- Only when the filters are out of sight (public/bar.js). -->
			<div class="fp-filters-toggle">
				<button class="btn btn-sm btn-light" type="button" data-filters-toggle aria-expanded="false" aria-controls="fp-queue-filters"><i class="fa fa-filter"></i> <span data-filters-label>{{tx("feed-publisher:queue.filters")}}</span></button>
			</div>
		</div>
	</div>

	<div data-queue-start></div>
	<div class="d-flex flex-wrap gap-2 align-items-center mb-2 d-none" data-queue-clear-bar>
		<span class="text-sm text-secondary flex-grow-1" data-queue-retention></span>
		<button class="btn btn-sm btn-outline-danger" type="button" data-queue-action="clear" data-manage-only><i class="fa fa-trash-can"></i> {{tx("feed-publisher:queue.clear")}}</button>
	</div>

	<div data-queue-info class="text-sm text-secondary mb-2"></div>
	<div class="fp-queue-list" data-queue-list>
		<p class="text-secondary text-sm">{{tx("feed-publisher:journal.loading")}}</p>
	</div>

	<nav class="mt-3 d-flex justify-content-between align-items-center" data-pager="queue">
		<span class="text-sm text-secondary" data-pager-info></span>
		<div class="btn-group fp-pager" role="group">
			<button class="btn btn-sm btn-outline-secondary" type="button" data-pager-go="prev" aria-label="{{tx("feed-publisher:pager.prev")}}" title="{{tx("feed-publisher:pager.prev")}}"><i class="fa fa-chevron-left"></i></button>
			<span class="btn btn-sm btn-outline-secondary fp-pager-current" aria-current="page" data-pager-current>1 / 1</span>
			<button class="btn btn-sm btn-outline-secondary" type="button" data-pager-go="next" aria-label="{{tx("feed-publisher:pager.next")}}" title="{{tx("feed-publisher:pager.next")}}"><i class="fa fa-chevron-right"></i></button>
		</div>
	</nav>
</div>
