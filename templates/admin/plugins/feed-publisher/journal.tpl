<div class="tab-pane fade" id="fp-journal" role="tabpanel">
	<div class="card fp-list-card">
		<div class="card-header fw-semibold d-flex flex-wrap gap-2 align-items-center">
			<span class="me-auto">{{tx("feed-publisher:tab.journal")}}</span>
			<select class="form-select form-select-sm w-auto" id="fp-journal-type" aria-label="{{tx("feed-publisher:journal.filter-type")}}">
				<option value="">{{tx("feed-publisher:journal.all-types")}}</option>
				<option value="settings">{{tx("feed-publisher:journal.type.settings")}}</option>
				<option value="control">{{tx("feed-publisher:journal.type.control")}}</option>
				<option value="access">{{tx("feed-publisher:journal.type.access")}}</option>
				<option value="feed">{{tx("feed-publisher:journal.type.feed")}}</option>
				<option value="publish">{{tx("feed-publisher:journal.type.publish")}}</option>
				<option value="skip">{{tx("feed-publisher:journal.type.skip")}}</option>
				<option value="item">{{tx("feed-publisher:journal.type.item")}}</option>
				<option value="purge">{{tx("feed-publisher:journal.type.purge")}}</option>
				<option value="template">{{tx("feed-publisher:journal.type.template")}}</option>
				<option value="bot">{{tx("feed-publisher:journal.type.bot")}}</option>
				<option value="config">{{tx("feed-publisher:journal.type.config")}}</option>
				<option value="error">{{tx("feed-publisher:journal.type.error")}}</option>
			</select>
			<button class="btn btn-sm btn-light" data-action="refresh-journal" type="button"><i class="fa fa-rotate"></i> {{tx("feed-publisher:journal.refresh")}}</button>
		</div>
		<div class="table-responsive">
			<table class="table table-sm text-sm align-middle mb-0">
				<thead>
					<tr>
						<th>{{tx("feed-publisher:journal.col-date")}}</th>
						<th>{{tx("feed-publisher:journal.col-user")}}</th>
						<th>{{tx("feed-publisher:journal.col-type")}}</th>
						<th>{{tx("feed-publisher:journal.col-action")}}</th>
						<th>{{tx("feed-publisher:journal.col-details")}}</th>
					</tr>
				</thead>
				<tbody id="fp-journal-rows">
					<tr><td colspan="5" class="text-secondary">{{tx("feed-publisher:journal.loading")}}</td></tr>
				</tbody>
			</table>
		</div>

		<nav class="fp-list-foot d-flex justify-content-between align-items-center" data-pager="journal">
			<span class="text-sm text-secondary" data-pager-info></span>
			<div class="btn-group fp-pager" role="group">
				<button class="btn btn-sm btn-outline-secondary" type="button" data-pager-go="prev" aria-label="{{tx("feed-publisher:pager.prev")}}" title="{{tx("feed-publisher:pager.prev")}}"><i class="fa fa-chevron-left"></i></button>
				<span class="btn btn-sm btn-outline-secondary fp-pager-current" aria-current="page" data-pager-current>1 / 1</span>
				<button class="btn btn-sm btn-outline-secondary" type="button" data-pager-go="next" aria-label="{{tx("feed-publisher:pager.next")}}" title="{{tx("feed-publisher:pager.next")}}"><i class="fa fa-chevron-right"></i></button>
			</div>
		</nav>
	</div>
</div>
