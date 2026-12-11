import type { NextPage } from 'next';
import React, { useState } from 'react';

import { PageContainer } from '@/components/common/PageContainer';
import { EventCaptureReview } from '@/components/event/EventCaptureReview';
import { EventSetupForm } from '@/components/event/EventSetupForm';
import { LiveBoothRunner } from '@/components/event/LiveBoothRunner';
import { MyEventsList } from '@/components/event/MyEventsList';
import { EventCaptureRecord, EventConfig } from '@/utils/eventDb';

type EventViewMode = 'list' | 'setup' | 'booth' | 'review';

const EventPage: NextPage = () => {
  const [viewMode, setViewMode] = useState<EventViewMode>('list');
  const [selectedEvent, setSelectedEvent] = useState<EventConfig | undefined>();
  const [reviewTargetCapture, setReviewTargetCapture] = useState<EventCaptureRecord | undefined>();

  const handleCreateNew = () => {
    setSelectedEvent(undefined);
    setViewMode('setup');
  };

  const handleEditEvent = (event: EventConfig) => {
    setSelectedEvent(event);
    setViewMode('setup');
  };

  const handleSavedEvent = (saved: EventConfig) => {
    setSelectedEvent(saved);
    setViewMode('list');
  };

  const handleLaunchBooth = (event: EventConfig) => {
    setSelectedEvent(event);
    setReviewTargetCapture(undefined);
    setViewMode('booth');
  };

  const handleReviewCaptures = (event: EventConfig, capture?: EventCaptureRecord) => {
    setSelectedEvent(event);
    setReviewTargetCapture(capture);
    setViewMode('review');
  };

  return (
    <PageContainer favicon="🎉" title="Event Booth" subtitle="🎉 Event">
      {viewMode === 'list' && (
        <MyEventsList
          onCreateNew={handleCreateNew}
          onEditEvent={handleEditEvent}
          onLaunchBooth={handleLaunchBooth}
          onReviewCaptures={(evt) => handleReviewCaptures(evt)}
        />
      )}

      {viewMode === 'setup' && (
        <EventSetupForm
          initialEvent={selectedEvent}
          onSaved={handleSavedEvent}
          onCancel={() => setViewMode('list')}
        />
      )}

      {viewMode === 'booth' && selectedEvent && (
        <LiveBoothRunner
          event={selectedEvent}
          onExit={() => setViewMode('list')}
          onEditCapture={(cap) => handleReviewCaptures(selectedEvent, cap)}
        />
      )}

      {viewMode === 'review' && selectedEvent && (
        <EventCaptureReview
          event={selectedEvent}
          initialCapture={reviewTargetCapture}
          onBack={() => setViewMode('booth')}
        />
      )}
    </PageContainer>
  );
};

export default EventPage;